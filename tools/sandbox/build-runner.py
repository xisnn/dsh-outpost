"""Build both Android PIE executables with the pinned NDK."""

import argparse
from pathlib import Path
import platform
import subprocess


def main():
    parser = argparse.ArgumentParser(__doc__)
    parser.add_argument("ndk", type=Path)
    args = parser.parse_args()
    revision = "27.1.12297006"
    if f"Pkg.Revision = {revision}" not in (args.ndk / "source.properties").read_text():
        parser.error(f"expected NDK {revision}")
    system = platform.system()
    host = {"Linux": "linux-x86_64", "Windows": "windows-x86_64", "Darwin": "darwin-x86_64"}[system]
    clang = args.ndk / "toolchains/llvm/prebuilt" / host / "bin" / ("clang.exe" if system == "Windows" else "clang")
    main_dir = Path(__file__).resolve().parents[2] / "rurea-mobile/android/app/src/main"
    for abi, triple in [("arm64-v8a", "aarch64"), ("x86_64", "x86_64")]:
        out = main_dir / "jniLibs" / abi / "librurea_sandbox_runner.so"
        out.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([str(clang), f"--target={triple}-linux-android28", "-std=c11", "-Os", "-Wall", "-Wextra", "-Werror",
                        "-fPIE", "-pie", "-fstack-protector-strong", "-D_FORTIFY_SOURCE=2", "-Wl,-z,relro,-z,now,-z,noexecstack",
                        "-Wl,-z,max-page-size=16384,--build-id=sha1,--strip-all", "cpp/sandbox-runner/runner.c", "-o", str(out)],
                       cwd=main_dir, check=True)


if __name__ == "__main__":
    main()
