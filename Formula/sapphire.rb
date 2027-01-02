class Sapphire < Formula
  desc "Local daemon and dashboard for tickets, pull requests and agents"
  homepage "https://git.daven.cc/nathan/sapphire"
  version "0.1.3"
  license "MIT"

  # the forgejo release is private, so the download only answers when a token rides along
  token = ENV["HOMEBREW_FORGEJO_TOKEN"].to_s
  headers = token.empty? ? [] : ["Authorization: token #{token}"].freeze

  # the source repo is the git remote, which is also where the release tags live
  head "ssh://git@ssh.git.daven.cc/nathan/sapphire.git"

  livecheck do
    url :head
    strategy :git
    regex(/^v(\d+\.\d+\.\d+)$/i)
  end

  on_macos do
    on_arm do
      url "https://git.daven.cc/nathan/sapphire/releases/download/v0.1.3/sapphire_0.1.3_darwin_arm64.tar.gz", headers: headers
      sha256 "cc70baf4f9945f58b6ebdaa5c4ba00e69779996516e912d9fb26149860ff45ef"
    end

    on_intel do
      url "https://git.daven.cc/nathan/sapphire/releases/download/v0.1.3/sapphire_0.1.3_darwin_amd64.tar.gz", headers: headers
      sha256 "5039b3250be10b05e959c993258b9d351f8092206b425357e53aac5faa6f47a7"
    end
  end

  on_linux do
    on_arm do
      url "https://git.daven.cc/nathan/sapphire/releases/download/v0.1.3/sapphire_0.1.3_linux_arm64.tar.gz", headers: headers
      sha256 "928b5dc89fb92eda0283fbfafd7cf043b51ddac4b25e4337b118da0c65b63433"
    end

    on_intel do
      url "https://git.daven.cc/nathan/sapphire/releases/download/v0.1.3/sapphire_0.1.3_linux_amd64.tar.gz", headers: headers
      sha256 "c3dfc4e54d6b22f6bd42b2e6a56302c8b017812a525fd0a1a5503fb4dcbc0931"
    end
  end

  def install
    bin.install "sapphire", "sapphired"
  end

  test do
    assert_match "sapphire version #{version}", shell_output("#{bin}/sapphire --version")
  end
end
