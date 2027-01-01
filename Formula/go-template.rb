class GoTemplate < Formula
  desc "Starting point for a cobra command-line app"
  homepage "https://git.daven.cc/nathan/go-template"
  version "0.1.7"
  license "MIT"

  # the forgejo release is private, so the download only answers when a token rides along
  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s
  headers = token.empty? ? [] : ["Authorization: token #{token}"].freeze

  # the source repo is the git remote, which is also where the release tags live
  head "ssh://git@ssh.git.daven.cc/nathan/go-template.git"

  livecheck do
    url :head
    strategy :git
    regex(/^v(\d+\.\d+\.\d+)$/i)
  end

  on_macos do
    on_arm do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.7/go-template_0.1.7_darwin_arm64.tar.gz", headers: headers
      sha256 "4a7fcf3da4c53c710dd2a8a29ab7cc0e412dcce64ea9e4fd72ee42f3a2f2100f"
    end

    on_intel do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.7/go-template_0.1.7_darwin_amd64.tar.gz", headers: headers
      sha256 "34daf67dde1611d0bbec36c0e3bf4b79e85cb76bd00ef02bb163c992cc7c0d99"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.7/go-template_0.1.7_linux_arm64.tar.gz", headers: headers
      sha256 "b119a489ed4fb44382daa5d40ba7e2e24c697349ea53e1cc8990bcbed361f687"
    end

    on_intel do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.7/go-template_0.1.7_linux_amd64.tar.gz", headers: headers
      sha256 "1af89fe2c45259ce735982470435cca44b857d2682750ffa936fb4f247148e43"
    end
  end

  def install
    bin.install "go-template"
  end

  test do
    assert_match "go-template #{version}", shell_output("#{bin}/go-template version --short")
  end
end
