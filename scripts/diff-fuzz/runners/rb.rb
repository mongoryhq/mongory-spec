# frozen_string_literal: true

# Usage: ruby rb.rb <mongory-rb dir> <cases.ndjson>; prints "id<TAB>T|F|E" per line.
$LOAD_PATH.unshift(File.join(ARGV[0], 'lib'))
require 'json'
require 'mongory'

File.foreach(ARGV[1]) do |line|
  row = JSON.parse(line)
  result =
    begin
      Mongory.compile(row['condition']).match?(row['record']) ? 'T' : 'F'
    rescue StandardError
      'E'
    end
  puts "#{row['id']}\t#{result}"
end
