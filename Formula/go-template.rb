class GoTemplate < Formula
  desc "Starting point for a cobra command-line app"
  homepage "https://git.daven.cc/nathan/go-template"
  version "0.1.8"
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
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.8/go-template_0.1.8_darwin_arm64.tar.gz", headers: headers
      sha256 "d6311027bda70431e754ba04572305e258bcccd5848669c27ba80304940bcdd6"
    end

    on_intel do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.8/go-template_0.1.8_darwin_amd64.tar.gz", headers: headers
      sha256 "0e4d278e523e4a16b772599307ee8ffbed1cf8bc70b277fe1bf85cbdd67afd8f"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.8/go-template_0.1.8_linux_arm64.tar.gz", headers: headers
      sha256 "70e4a83527854f3b9c306b199242c910949bf0692bc947a99d4283ac8937a515"
    end

    on_intel do
      url "https://git.daven.cc/nathan/go-template/releases/download/v0.1.8/go-template_0.1.8_linux_amd64.tar.gz", headers: headers
      sha256 "61d492b1789b1d48db02f62f94b3e2fa5cb68c32dc3fdac0ddd623e38ef5aacc"
    end
  end

  def install
    bin.install "go-template"
  end

  test do
    assert_match "go-template #{version}", shell_output("#{bin}/go-template version --short")
  end
end
