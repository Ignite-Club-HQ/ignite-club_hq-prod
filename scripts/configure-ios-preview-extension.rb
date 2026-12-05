require 'xcodeproj'
require 'fileutils'
require 'open3'
require 'tempfile'

app_root = 'ios/App'
project = Xcodeproj::Project.open("#{app_root}/App.xcodeproj")
app = project.targets.find { |target| target.name == 'App' } or abort 'Missing App target'
bundle_id = app.build_configurations.first.build_settings.fetch('PRODUCT_BUNDLE_IDENTIFIER')
extension_id = "#{bundle_id}.IcpNotificationService"
plist = Xcodeproj::Plist
profiles = ["~/Library/MobileDevice/Provisioning Profiles", '~/Library/Developer/Xcode/UserData/Provisioning Profiles']
profile = profiles.flat_map { |directory| Dir.glob(File.expand_path("#{directory}/*.mobileprovision")) }.filter_map do |path|
  metadata, status = Open3.capture2('security', 'cms', '-D', '-i', path)
  next unless status.success?
  info = Tempfile.create(['profile', '.plist']) do |file|
    file.write(metadata)
    file.flush
    plist.read_from_path(file.path)
  end
  next unless info.dig('Entitlements', 'application-identifier')&.end_with?(".#{extension_id}")
  info
end.first
simulator = ARGV == ['--simulator']
unless simulator || profile
  puts "No signing profile for #{extension_id}. This build keeps standard ICP push."
  exit
end

target_name = 'IcpNotificationService'
exit if project.targets.any? { |target| target.name == target_name }
deployment = app.build_configurations.first.build_settings.fetch('IPHONEOS_DEPLOYMENT_TARGET', '16.0')
extension_target = project.new_target(:app_extension, target_name, :ios, deployment)
group = project.main_group.new_group(target_name, target_name)
app_group = project.main_group.find_subpath('App', false) || abort('Missing App source group')
prefix = profile ? profile.fetch('ApplicationIdentifierPrefix').first + '.' : '$(AppIdentifierPrefix)'
keychain_group = "#{prefix}#{bundle_id}.ignitepreviews"
FileUtils.mkdir_p("#{app_root}/#{target_name}")

['IcpNativePreviewKeys.swift', 'IcpNativePreviewPlugin.swift'].each do |file|
  FileUtils.cp("native/#{file}", "#{app_root}/App/#{file}")
  app.add_file_references([app_group.new_file(file)])
end
keys = app_group.files.find { |file| file.path == 'IcpNativePreviewKeys.swift' }
FileUtils.cp('native/IcpNotificationService.swift', "#{app_root}/#{target_name}/IcpNotificationService.swift")
extension_target.add_file_references([keys, group.new_file('IcpNotificationService.swift')])

app_info = "#{app_root}/App/Info.plist"
info = plist.read_from_path(app_info)
info['IcpPreviewKeychainGroup'] = keychain_group
plist.write_to_path(info, app_info)
app_entitlements = "#{app_root}/App/App.entitlements"
entitlements = File.exist?(app_entitlements) ? plist.read_from_path(app_entitlements) : {}
entitlements['keychain-access-groups'] = (Array(entitlements['keychain-access-groups']) + [keychain_group]).uniq
plist.write_to_path(entitlements, app_entitlements)
app.build_configurations.each { |config| config.build_settings['CODE_SIGN_ENTITLEMENTS'] = 'App/App.entitlements' }
plist.write_to_path({ 'keychain-access-groups' => [keychain_group] }, "#{app_root}/#{target_name}/Service.entitlements")

info = {
  'CFBundleIdentifier' => '$(PRODUCT_BUNDLE_IDENTIFIER)', 'CFBundleName' => '$(PRODUCT_NAME)',
  'CFBundleDisplayName' => 'Ignite notification preview', 'CFBundleExecutable' => '$(EXECUTABLE_NAME)',
  'CFBundlePackageType' => 'XPC!', 'CFBundleVersion' => '$(CURRENT_PROJECT_VERSION)',
  'CFBundleShortVersionString' => '$(MARKETING_VERSION)', 'IcpPreviewKeychainGroup' => keychain_group,
  'NSExtension' => { 'NSExtensionPointIdentifier' => 'com.apple.usernotifications.service',
                     'NSExtensionPrincipalClass' => '$(PRODUCT_MODULE_NAME).IcpNotificationService' }
}
plist.write_to_path(info, "#{app_root}/#{target_name}/Info.plist")
extension_target.build_configurations.each do |config|
  config.build_settings.merge!({
    'PRODUCT_BUNDLE_IDENTIFIER' => extension_id, 'INFOPLIST_FILE' => "#{target_name}/Info.plist",
    'GENERATE_INFOPLIST_FILE' => 'NO', 'CODE_SIGN_ENTITLEMENTS' => "#{target_name}/Service.entitlements",
    'APPLICATION_EXTENSION_API_ONLY' => 'YES', 'SKIP_INSTALL' => 'YES', 'SWIFT_VERSION' => '5.0',
    'PRODUCT_NAME' => target_name,
    'CURRENT_PROJECT_VERSION' => '1', 'MARKETING_VERSION' => '1.0', 'VERSIONING_SYSTEM' => 'apple-generic'
  })
  config.build_settings['DEVELOPMENT_TEAM'] = profile['TeamIdentifier'].first if profile
end
app.add_dependency(extension_target)
embed = app.new_copy_files_build_phase('Embed notification service extension')
embed.dst_subfolder_spec = '13'
embed.add_file_reference(extension_target.product_reference, true).settings = { 'ATTRIBUTES' => ['RemoveHeadersOnCopy'] }

delegate = "#{app_root}/App/AppDelegate.swift"
source = File.read(delegate)
anchor = 'registerPluginInstance(NativeFileExportPlugin())'
abort 'Missing existing Capacitor plugin registration' unless source.include?(anchor)
File.write(delegate, source.sub(anchor, "#{anchor}\n        bridge?.registerPluginInstance(IcpNativePreviewPlugin())"))
project.save
