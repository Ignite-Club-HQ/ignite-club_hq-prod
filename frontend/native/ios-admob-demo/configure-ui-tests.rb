require 'fileutils'
require 'xcodeproj'

root = 'ios/App'
project_path = "#{root}/App.xcodeproj"
project = Xcodeproj::Project.open(project_path)
app = project.targets.find { |target| target.name == 'App' } or abort 'Missing App target'
name = 'AdMobDemoUITests'
source = 'TrackingPromptTests.swift'
FileUtils.mkdir_p("#{root}/#{name}")
FileUtils.cp("native/ios-admob-demo/#{source}", "#{root}/#{name}/#{source}")
target = project.new_target(:ui_test_bundle, name, :ios, '16.0')
target.add_dependency(app)
target.source_build_phase.add_file_reference(project.main_group.new_group(name, name).new_file(source))
target.build_configurations.each do |configuration|
  configuration.build_settings.merge!({
    'GENERATE_INFOPLIST_FILE' => 'YES',
    'PRODUCT_NAME' => name,
    'PRODUCT_BUNDLE_IDENTIFIER' => 'app.igniteclubhq.admobdemotests',
    'SWIFT_VERSION' => '5.0',
    'TEST_TARGET_NAME' => app.name
  })
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_build_target(app)
scheme.add_build_target(target, false)
scheme.add_test_target(target)
scheme.set_launch_target(app)
scheme.save_as(project_path, 'AdMobDemo', true)
