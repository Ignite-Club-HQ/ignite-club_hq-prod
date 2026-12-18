require 'fileutils'
require 'xcodeproj'

project = Xcodeproj::Project.open('ios/App/App.xcodeproj')
target = project.targets.find { |candidate| candidate.name == 'App' } or abort 'Missing App target'
group = project.main_group.find_subpath('App', false) or abort 'Missing App source group'
file = 'PrivacyInfo.xcprivacy'
FileUtils.cp("native/#{file}", "ios/App/App/#{file}")
reference = group.files.find { |candidate| candidate.path == file } || group.new_file(file)
target.resources_build_phase.add_file_reference(reference) unless target.resources_build_phase.files_references.include?(reference)
project.save
