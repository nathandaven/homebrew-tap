class Clout < Formula
  desc "Count the commits and stats your forges report for your profile"
  homepage "https://git.daven.cc/nathan/clout"
  version "0.1.7"
  license "MIT"

  # the forgejo release is private, so the download only answers when a token rides along
  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s
  headers = token.empty? ? [] : ["Authorization: token #{token}"].freeze

  # the source repo is the git remote, which is also where the release tags live
  head "ssh://git@ssh.git.daven.cc/nathan/clout.git"

  livecheck do
    url :head
    strategy :git
    regex(/^v(\d+\.\d+\.\d+)$/i)
  end

  on_macos do
    on_arm do
      url "https://git.daven.cc/nathan/clout/releases/download/v0.1.7/clout_0.1.7_darwin_arm64.tar.gz", headers: headers
      sha256 "e3ce1502614ad691d74aca688f8e0e3823ff9960593599a173c4aa54fb407cd7"
    end

    on_intel do
      url "https://git.daven.cc/nathan/clout/releases/download/v0.1.7/clout_0.1.7_darwin_amd64.tar.gz", headers: headers
      sha256 "bd451779d650a525bfce646153dabfa9f9b98a1b7af94c60deec01105cbb2c00"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/clout/releases/download/v0.1.7/clout_0.1.7_linux_arm64.tar.gz", headers: headers
      sha256 "dbb6d6fc3e88d536d6f649c9fff21c7aeae6a0570747fd090eaeceb967920d7c"
    end

    on_intel do
      url "https://git.daven.cc/nathan/clout/releases/download/v0.1.7/clout_0.1.7_linux_amd64.tar.gz", headers: headers
      sha256 "c81ac09162bfaac2d3f7685a2a0d6ee00e745982801513b5fbfc60b28ef045c3"
    end
  end

  def install
    bin.install "clout"
  end

  test do
    assert_match "clout #{version}", shell_output("#{bin}/clout version --short")
  end
end
