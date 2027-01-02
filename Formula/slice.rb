class Slice < Formula
  desc "Git worktree manager built around slices"
  homepage "https://git.daven.cc/nathan/slice"
  version "1.0.2"
  license "GPL-3.0-only"

  # the forgejo release is private, so the download only answers when a token rides along
  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s
  headers = token.empty? ? [] : ["Authorization: token #{token}"].freeze

  # the source repo is the git remote, which is also where the release tags live
  head "ssh://git@ssh.git.daven.cc/nathan/slice.git"

  livecheck do
    url :head
    strategy :git
    regex(/^v(\d+\.\d+\.\d+)$/i)
  end

  on_macos do
    on_arm do
      url "https://git.daven.cc/nathan/slice/releases/download/v1.0.2/slice_1.0.2_darwin_arm64.tar.gz", headers: headers
      sha256 "74f326737064871d39e6b830e77f08ce325b9cb364e247c2e1279a54c9cbf488"
    end

    on_intel do
      url "https://git.daven.cc/nathan/slice/releases/download/v1.0.2/slice_1.0.2_darwin_amd64.tar.gz", headers: headers
      sha256 "720fd9a34af105b96ed4dd68b8963318fea0948521ed1914a68253cea282ee4f"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/slice/releases/download/v1.0.2/slice_1.0.2_linux_arm64.tar.gz", headers: headers
      sha256 "a6bb3f071ec23dc75466703c08b45a3975d4182b8231dc69bb5195c258842f8c"
    end

    on_intel do
      url "https://git.daven.cc/nathan/slice/releases/download/v1.0.2/slice_1.0.2_linux_amd64.tar.gz", headers: headers
      sha256 "2208fcada448abc85392dfacd868de5fcf1c35132525acdf4295de5cae17a1d0"
    end
  end

  def install
    bin.install "slice"
  end

  test do
    assert_match "slice version #{version}", shell_output("#{bin}/slice --version")
  end
end
