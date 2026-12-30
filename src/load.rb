require 'json'
require 'fileutils'

def install(files, version = '5.0')
  JSON.parse(files).each do |path, source|
    file = "/lab/#{path}"
    FileUtils.mkdir_p(File.dirname(file))
    File.write(file, source)
  end
  $LOAD_PATH.unshift('/lab')
  require 'kernel'
  require 'upgrade'
  Notebook.start(version)
end
