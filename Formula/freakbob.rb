class Freakbob < Formula
  desc "Terminal agent in Go, with its behaviour written in Lua"
  homepage "https://git.daven.cc/nathan/freakbob"
  version "0.3.2"
  license "MIT"

  # the forgejo release is private, so the download only answers when a token rides along
  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s
  headers = token.empty? ? [] : ["Authorization: token #{token}"].freeze

  # the source repo is the git remote, which is also where the release tags live
  head "ssh://git@ssh.git.daven.cc/nathan/freakbob.git"

  livecheck do
    url :head
    strategy :git
    regex(/^v(\d+\.\d+\.\d+)$/i)
  end

  on_macos do
    on_arm do
      url "https://git.daven.cc/nathan/freakbob/releases/download/v0.3.2/freakbob_0.3.2_darwin_arm64.tar.gz", headers: headers
      sha256 "84835f6ec598db52a1f1e72d94154d5fe6bca8b13e06a15d910e97d67b6646b6"
    end

    on_intel do
      url "https://git.daven.cc/nathan/freakbob/releases/download/v0.3.2/freakbob_0.3.2_darwin_amd64.tar.gz", headers: headers
      sha256 "0e5a362795b1b614d71837cf5ca58ed2a888f124242d4c7c96f7d470673538c1"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/freakbob/releases/download/v0.3.2/freakbob_0.3.2_linux_arm64.tar.gz", headers: headers
      sha256 "7f2ba9936d1452dfc87484178ce587734f62fed3bf64a5ad62293c9a43ccda6d"
    end

    on_intel do
      url "https://git.daven.cc/nathan/freakbob/releases/download/v0.3.2/freakbob_0.3.2_linux_amd64.tar.gz", headers: headers
      sha256 "4af7cfe467a51f0fbf2d0190ea48f5cd6348655b11abdf14a79b7f4884ac304e"
    end
  end

  def install
    bin.install "freakbob"
  end

  test do
    assert_match "/info", shell_output("#{bin}/freakbob --help")
  end
end
