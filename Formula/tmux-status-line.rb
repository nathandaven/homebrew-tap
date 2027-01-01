class TmuxStatusLine < Formula
  desc "Every tmux status line segment in one binary"
  homepage "https://git.daven.cc/nathan/tmux-status-line"
  version "0.1.0"
  license "MIT"

  # the forgejo release is private, so the download only answers when a token rides along
  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s
  headers = token.empty? ? [] : ["Authorization: token #{token}"].freeze

  # the source repo is the git remote, which is also where the release tags live
  head "ssh://git@ssh.git.daven.cc/nathan/tmux-status-line.git"

  livecheck do
    url :head
    strategy :git
    regex(/^v(\d+\.\d+\.\d+)$/i)
  end

  on_macos do
    on_arm do
      url "https://git.daven.cc/nathan/tmux-status-line/releases/download/v0.1.0/tmux-status-line_0.1.0_darwin_arm64.tar.gz", headers: headers
      sha256 "c8a9d8814c3545c1107a97aaad29dd2c9ab3a854190a73038e3bfce92c0cbd74"
    end

    on_intel do
      url "https://git.daven.cc/nathan/tmux-status-line/releases/download/v0.1.0/tmux-status-line_0.1.0_darwin_amd64.tar.gz", headers: headers
      sha256 "b017e50238049be0f22b1ede999f6fe83a9f65e425a0d0228fca5c4c6cb9994a"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/tmux-status-line/releases/download/v0.1.0/tmux-status-line_0.1.0_linux_arm64.tar.gz", headers: headers
      sha256 "93705ae406cc5bfb2c9dfc501136e1ab8bb9cde6835f640fad8876b62dc6c059"
    end

    on_intel do
      url "https://git.daven.cc/nathan/tmux-status-line/releases/download/v0.1.0/tmux-status-line_0.1.0_linux_amd64.tar.gz", headers: headers
      sha256 "391c7eecb41034cd205689aebf8f642e650456288dc40c5c048c4e43a46ed91b"
    end
  end

  def install
    bin.install "tmux-status-line"
  end

  test do
    assert_match "tmux-status-line #{version}", shell_output("#{bin}/tmux-status-line version --short")
  end
end
