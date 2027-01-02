class Tinter < Formula
  desc "Theme manager and generator for tinted themes"
  homepage "https://git.daven.cc/nathan/tinter"
  version "0.1.2"
  license "MIT"

  # the forgejo release is private, so the download only answers when a token rides along
  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s
  headers = token.empty? ? [] : ["Authorization: token #{token}"].freeze

  # the source repo is the git remote, which is also where the release tags live
  head "ssh://git@ssh.git.daven.cc/nathan/tinter.git"

  livecheck do
    url :head
    strategy :git
    regex(/^v(\d+\.\d+\.\d+)$/i)
  end

  on_macos do
    on_arm do
      url "https://git.daven.cc/nathan/tinter/releases/download/v0.1.2/tinter_0.1.2_darwin_arm64.tar.gz", headers: headers
      sha256 "a5ecf4b76f465eb7ffe461d2a71df4acfc3e81212b7bc8b2c68ef6f01797de1c"
    end

    on_intel do
      url "https://git.daven.cc/nathan/tinter/releases/download/v0.1.2/tinter_0.1.2_darwin_amd64.tar.gz", headers: headers
      sha256 "f205a59a91cb89c9d76fe848e0e9edfe2d2e20cb92b7ef6a378dba9dc1f08eaa"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/tinter/releases/download/v0.1.2/tinter_0.1.2_linux_arm64.tar.gz", headers: headers
      sha256 "4497f0c6d3f1522d50d88bbe4c06da7d3c814f673570a3b9442e985b1f023b2c"
    end

    on_intel do
      url "https://git.daven.cc/nathan/tinter/releases/download/v0.1.2/tinter_0.1.2_linux_amd64.tar.gz", headers: headers
      sha256 "e551ceb4186c7de469b2fe76785c8aaf1440c239aba432e11869f1f75c59067b"
    end
  end

  def install
    bin.install "tinter"
  end

  test do
    assert_match "tinter version #{version}", shell_output("#{bin}/tinter --version")
  end
end
