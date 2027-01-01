class GoTemplate < Formula
  desc "Starting point for a cobra command-line app"
  homepage "https://git.daven.cc/nathan/go-template"
  version "0.1.9"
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
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.9/go-template_0.1.9_darwin_arm64.tar.gz", headers: headers
      sha256 "34f86fa199f9fc2632c634c75a39a024cb15456ac37b34bc9504a72949643c58"
    end

    on_intel do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.9/go-template_0.1.9_darwin_amd64.tar.gz", headers: headers
      sha256 "6cf3d6d84beb8385b9fd8dd7996ee0b53e95277920252116db43a3decff7d8e4"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.9/go-template_0.1.9_linux_arm64.tar.gz", headers: headers
      sha256 "f48b06acacb995ffc8e59942823de18d5244d0ae9087aae672cbd433698317d2"
    end

    on_intel do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.9/go-template_0.1.9_linux_amd64.tar.gz", headers: headers
      sha256 "9a2fe76bea558099c64ad1a16929e1512dc2f04ae4089dbb96fd99bb43a9734a"
    end
  end

  def install
    bin.install "go-template"
  end

  test do
    assert_match "go-template #{version}", shell_output("#{bin}/go-template version --short")
  end
end
