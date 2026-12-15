<div align="center">

**English** | [简体中文](README_CN.md)

# Rurea

**An on-device Android AI Agent & companion that runs without a PC and doesn't hijack your main screen.**

Native UI control + background virtual display · Rootless local Linux sandbox · Offline WebGL2 2.5D portrait · Code-level payment & password guardrails

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Latest Release](https://img.shields.io/github/v/release/xisnn/Rurea?label=Release&color=6d28d9)](https://github.com/xisnn/Rurea/releases/latest)
[![Android](https://img.shields.io/badge/Android-7.0%2B%20%28API%2024%2B%29-3DDC84?logo=android&logoColor=white)](rurea-mobile/android/build.gradle)
[![Stack](https://img.shields.io/badge/Stack-Kotlin%20%2B%20React%20Native-7F52FF)](rurea-mobile)
[![No Root](https://img.shields.io/badge/Root-Not%20Required-10b981)](#progressive-onboarding)

[Download APK (`v0.19.0`)](https://github.com/xisnn/Rurea/releases/latest) · [Verify APK](docs/release-verification.md) · [Device Matrix](#device-compatibility-matrix) · [Contributing](CONTRIBUTING.md)

</div>

---

## Live Demos

| Offline WebGL2 2.5D Portrait | Floating Capsule Context-Aware Reply | On-Device Sandbox & Document Preview |
| :---: | :---: | :---: |
| ![Offline WebGL2 2.5D portrait switching from moonlit courtyard to sunlit window](docs/demos/webgl2-portrait.gif) | ![Floating capsule recognizing contact, drafting 3 tone options, and filling input without sending](docs/demos/capsule-reply.gif) | ![Generating a 3-slide PPT on device and inspecting slides and speaker notes in-app](docs/demos/sandbox-doc-preview.gif) |
| Real-time breathing, blinking, and day/night lighting (`Courtyard` ↔ `Sunlit Window`), rendered locally with zero third-party character SDKs. | Reads the active chat screen, recognizes the contact & relationship, drafts 3 reply styles in an isolated channel, and fills the input box on tap without auto-sending. | Runs `doc_create_ppt` right on the phone, renders slide previews in-app, and opens structured outlines with speaker notes in Mobile Workbench. |

---

## Why Rurea?

Most mobile automation agents either tether your phone to a desktop controller or freeze your main screen while tapping through apps. Rurea is built as a standalone daily-driver Android app from the ground up:

| Capability | Traditional Phone Automation Agents (PC-driven / Foreground-only) | Rurea |
| --- | --- | --- |
| **Runs without a PC** | Requires a PC or server to run the main controller loop | Runs standalone on Android; optional zero-dependency desktop MCP node is only started when you want to reach PC files |
| **Keeps your main screen free** | Takes over the foreground display; you cannot use your phone while it works | Supports a **background virtual display** on Android 11+ (API 30+) so tasks run off-screen while your main screen stays usable |
| **Beyond tapping UI** | Limited to GUI clicks and text entry | Built-in **rootless local Linux sandbox** + `SKILL.md` workflows to run scripts and deliver/preview PDF & Office files in-app |
| **Safe on a daily-driver phone** | Often built as developer test harnesses with minimal consumer guardrails | **3-tier approval modes** plus code-level hard blocks on real payments, banking apps, password fields, and self-UI edits |
| **Companion & lightweight replies** | Command runner only | Multi-companion personas & long-term memory, offline WebGL2 2.5D voice calls, and contact-isolated floating reply drafting |

---

## Progressive Onboarding

You do not need to grant high-privilege permissions on day one. Unlock capabilities at your own pace:

### Level 1 — 1-Minute Zero-Permission Start (Android 7.0+ / API 24+)

1. Download the signed `rurea-v0.19.0.apk` from [Releases](https://github.com/xisnn/Rurea/releases/latest) and verify its SHA-256 checksum via [docs/release-verification.md](docs/release-verification.md).
2. Open **Settings → Model & Search** and configure your preferred LLM API key (or OpenAI-compatible endpoint).
3. Start chatting with multi-companion personas & memory, or tap into **Voice Call** for the offline WebGL2 2.5D portrait right away — no Accessibility or ADB permissions required.

### Level 2 — 3-Minute On-Device Productivity

1. Use **Mobile Workbench** (built-in rootless Linux sandbox) to run scripts, transform local files, and assemble deliverables directly on your phone.
2. Trigger reusable `SKILL.md` workflows — explore the [built-in skills](rurea-mobile/android/app/src/main/assets/skills) for structured notes, cross-platform comparisons, and video/post digests, or import your own `SKILL.md` / ZIP packs.
3. Generate PowerPoint, Word, Excel, or PDF files and inspect rendered pages plus speaker notes directly inside Rurea before saving or sharing.

### Level 3 — 5-Minute Full Autonomy (Android 11+ / API 30+)

1. Open **Settings → Phone & Virtual Display** and enable the Android **Accessibility Service**. Start with a read-only check to confirm Rurea can inspect the target screen.
2. Complete on-device **Wireless Debugging** pairing on trusted Wi-Fi to enable the **background virtual display**.
3. Optionally enable local port `5555` keepalive before switching to 5G, and turn on **Auto-reconnect Accessibility** so the background service attempts to restore authorized connections even after swiping the app away from Recents.
4. Unlock the **Floating Capsule** (context-aware reply drafting), **Playbooks** (learnable app step guides), **Quick Pass** (local UI skip rules), and system assistant collaboration (such as Xiaomi Super XiaoAi).

> **Version note:** Rurea installs and runs on **Android 7.0+ (API 24+)** (`targetSdk 36`). On-device Wireless Debugging pairing and the background virtual display require **Android 11+ (API 30+)**; background keepalive and recovery behavior also depend on OEM power-management policies.

---

## Core Capabilities

### Companions & Offline Voice Calls

- **Multi-Companion Workspace**: Organize threads by companion with independent personas (`SOUL.md`), memories, and editable conversation titles.
- **Offline WebGL2 2.5D Portrait**: Real-time breathing, blinking, and scene lighting (`Courtyard`, `Sunlit Window`, or `Auto Day/Night`) rendered locally via WebGL2 with no third-party avatar SDK. Online traffic is only used for the LLM, ASR, or TTS providers you choose.

### Foreground & Background Phone Control

- **Native Screen Automation**: Uses Android Accessibility Service to read UI hierarchies, tap, scroll, and type — or delegates compatible apps to a **background virtual display** (Android 11+) so your foreground screen stays uninterrupted.
- **Resilient Local Wireless Bridge**: Supports on-device Wireless Debugging pairing over trusted Wi-Fi, optional local port `5555` keepalive across Wi-Fi → 5G handoffs, and bounded auto-recovery after recents swipe (re-confirmation is required if the OS revokes authorization).
- **Floating Capsule Reply Drafting**: Reads the current chat on screen, identifies the contact and relationship preset, drafts 3 tone options in an isolated lightweight channel without polluting your main thread, and fills the input box on tap without ever auto-sending.
- **System Assistant Collaboration**: On compatible Xiaomi devices, `assistant_search` queries Super XiaoAi via the virtual display and waits for the final response body before returning it to the conversation.

### Sandbox, Playbooks, Quick Pass & Skills

- **Rootless Linux Sandbox**: Execute scripts and process workspace files on-device without Root, then preview generated Office & PDF documents in-app before exporting.
- **Playbooks & Quick Pass**: Save and edit per-app automation steps in **Playbooks**; handle repetitive onboarding popups and skip buttons via local **Quick Pass** rules (optionally scoped to active tasks only) to save tokens and latency.
- **Open `SKILL.md` Ecosystem**: Progressive-disclosure (`on-demand`) skill files in plain Markdown + YAML frontmatter. Browse [built-in skills](rurea-mobile/android/app/src/main/assets/skills) or import custom `.md` / `.zip` packs.

---

## Safety, Approval Modes & Privacy

Configure automation autonomy under **Settings → Safety & Approval**. **Balanced** is recommended for first-time use:

| Mode | What Requires Your Confirmation |
| --- | --- |
| **Strict** | Step-by-step confirmation for taps, text input, workspace writes, and long-term memory saves. |
| **Balanced** *(Default)* | Routine browsing, short searches, and reversible local actions run automatically; outbound messaging, publishing, and destructive actions prompt for approval. |
| **Full Access** | Allows broader automation including sharing and outbound actions. Enable only when you trust the task and target app. |

**Hardcoded across all modes (`ActionSafetyPolicy`):** Rurea strictly blocks **real payments**, **banking apps**, **password input fields**, and **automated writes to Rurea's own UI**. Always take over manually on sensitive system or financial screens.

When using online LLMs, speech services, or system assistants, those requests are sent to the providers you configured. Grant app and file permissions on a least-privilege basis, use Wireless Debugging only on trusted networks, and never post API keys, pairing codes, private chats, or unredacted screenshots in public issues or logs. See [SECURITY.md](SECURITY.md) for reporting guidelines.

---

## Device Compatibility Matrix

Android OEMs differ significantly in Accessibility persistence, Wireless Debugging (`5555`) keepalive, and background power policies. Below is our verified baseline — **community test reports are warmly welcomed!**

| Device / Brand | OS / ROM | Level 1–2 (Chat / WebGL2 / Sandbox) | Level 3 (Accessibility / Virtual Display / 5555) | Status & Notes |
| --- | --- | :---: | :---: | --- |
| **Redmi K70** | HyperOS (Android 15–16) | ✅ Verified | ✅ Verified | Wireless ADB `5555` keepalive, bounded Accessibility recovery, and Super XiaoAi sub-display verified. |
| **Android 36 Emulator** | AOSP Android 16 (API 36) | ✅ Verified | ✅ Verified | Full CI & acceptance baseline (WebGL2 portrait, floating capsule, sandbox & PPT preview). |
| **Google Pixel** | Stock Android (11–16) | 🧪 Community Testing Needed | 🧪 Community Testing Needed | Looking for Pixel 7–9 real-device feedback. |
| **Samsung Galaxy** | One UI | 🧪 Community Testing Needed | 🧪 Community Testing Needed | Looking for One UI battery & virtual display feedback. |
| **OPPO / OnePlus** | ColorOS / OxygenOS | 🧪 Community Testing Needed | 🧪 Community Testing Needed | Looking for background keepalive feedback. |
| **vivo / iQOO** | OriginOS / FuntouchOS | 🧪 Community Testing Needed | 🧪 Community Testing Needed | Developer note: avoid `am instrument` on vivo (see [known-issues.md](docs/known-issues.md)). |
| **Huawei / Honor** | HarmonyOS / MagicOS | 🧪 Community Testing Needed | 🧪 Community Testing Needed | Looking for wireless debugging & Accessibility feedback. |

- 🧪 **Tested Rurea on your phone?** [Submit a Device Compatibility Report](https://github.com/xisnn/Rurea/issues/new?template=device-compatibility.yml) to help light up your brand in the matrix.
- 🧩 **Built a useful `SKILL.md`, Playbook, or Quick Pass rule?** [Share it with the community](https://github.com/xisnn/Rurea/issues/new?template=skill-playbook-share.yml).

---

## Repository Structure & Building from Source

| Directory | Description |
| --- | --- |
| [rurea-mobile](rurea-mobile) | Android application. React Native powers the UI; Kotlin implements the on-device agent runtime, screen control, ADB pairing, sandbox, and OS integration (`minSdkVersion 24`, `targetSdkVersion 36`). |
| [rurea-mcp-node](rurea-mcp-node) | Optional zero-dependency desktop MCP node. Start only when you want Rurea to access a designated folder on your computer; supports `--read-only`. |

### Prerequisites

- **Node.js 20+**, **JDK 21**, **Android SDK 36** (`Build Tools 36.0.0`, `NDK 27.1.12297006`), with `ANDROID_HOME` configured.
- On Windows, invoke `gradlew.bat` instead of `./gradlew`.

### Build & Test Android App (`rurea-mobile`)

```sh
cd rurea-mobile
npm ci
npm test
cd android
./gradlew --no-daemon --console=plain :agent-core:test :adb-pairing:testDebugUnitTest :app:compileDebugKotlin
./gradlew :app:assembleDebug -PDSH_TEST_APPLICATION_ID=com.dshoutpost.dev.rurea
```

The debug APK above uses an isolated application ID (`com.dshoutpost.dev.rurea`). Run `npm start` inside `rurea-mobile` to start Metro during development. Official releases use a protected signing certificate (`com.dshpocket`) — do not overwrite an official installation with a debug build.

### Run Optional Desktop MCP Node (`rurea-mcp-node`)

```sh
cd rurea-mcp-node
npm test
mkdir demo-workspace
npm start -- --workspace demo-workspace --read-only
```

---

## Testing, Verification & License

- [Mobile Test Suite Guide](rurea-mobile/tests/README.md) · [Android CI Workflow](.github/workflows/android.yml)
- [Device Acceptance Runbook](docs/rurea-acceptance-runbook.md) · [Dual-Device Regression Checklist](docs/rurea-dual-device-acceptance.md)
- [Release & Signing Verification](docs/release-verification.md) · [Known Issues & Platform Boundaries](docs/known-issues.md)
- [Security Policy](SECURITY.md) · [Contributing Guide](CONTRIBUTING.md) · [MIT License](LICENSE)
- Early **DSH Outpost `v0.18.3`** historical source code is archived read-only at [xisnn/dsh-outpost-archive](https://github.com/xisnn/dsh-outpost-archive).
