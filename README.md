<p align="center">
  <img src="docs/images/icon.png" width="96" alt="PersoDub" />
</p>

<h1 align="center">PersoDub</h1>

<p align="center"><strong>Natural dubbing from the best open models.</strong></p>

<p align="center">
  <a href="#get-started">Download</a> ·
  <a href="#what-you-can-do">What you can do</a> ·
  <a href="#hear-the-difference">Hear the difference</a> ·
  <a href="docs/usage.md">How to use it</a> ·
  <a href="docs/faq.md">FAQ</a> ·
  <a href="https://github.com/stronghamjji/PersoDub/issues">Report a problem</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License" /></a>
  <a href="docs/requirements.md"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg" alt="Platform" /></a>
  <a href="docs/languages.md"><img src="https://img.shields.io/badge/languages-646-orange.svg" alt="Languages" /></a>
  <a href="https://github.com/stronghamjji/PersoDub/releases"><img src="https://img.shields.io/github/v/release/stronghamjji/PersoDub?color=green" alt="Version" /></a>
  <a href="docs/privacy.md"><img src="https://img.shields.io/badge/privacy-footage%20can%20stay%20local-brightgreen.svg" alt="Privacy" /></a>
</p>

<p align="center">
  <a href="https://github.com/stronghamjji/PersoDub/releases/latest/download/PersoDub-1.2.0-arm64.dmg"><img src="https://img.shields.io/badge/Download-macOS%20(.dmg)-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" /></a>
  <a href="https://github.com/stronghamjji/PersoDub/releases/latest/download/PersoDub-Setup-1.2.0.exe"><img src="https://img.shields.io/badge/Download-Windows%20(.exe)-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
</p>

<p align="center">
  <img src="docs/images/finished-screen.png" width="100%"
       alt="A finished job, English into Spanish: the script line by line on the left, each line with its original, its translation and how well the dubbed line fits its slot; the player on the right showing the dubbed video; and a timeline underneath." />
</p>

<p align="center">Drop in a video. Clone the voice. Dub it into any of 646 languages. Fix any line.<br>Open-source and local-first, in each speaker's own voice: the ElevenLabs, HeyGen and Rask AI alternative you run yourself.</p>

<p align="center"><strong>Local-first</strong> means every step of a dub can run on your own computer, and with no key and no sign-in that is what it does.<br>Something leaves only when you choose a service for it: ChatGPT, once you sign in, or the Gemini API for translation, or the paid Perso API, which uploads the video.</p>

---

## What you can do

Home opens on five things to start: Dubbing, Text to Speech, Erase subtitles, Burn in subtitles and Download video.

<table>
<tr>
<td width="50%" valign="top">

<img src="docs/images/new-project.png" alt="Before dubbing: the video just dropped in, the switch between Step models and the All-in-one dubbing model, one field for each of the four steps, and the Start dubbing button" />

### Dub

One video in, one dubbed video out, in each speaker's own voice. Audio works too: WAV, FLAC, MP3 or M4A in, dubbed audio out. Drop a file or paste a link.

</td>
<td width="50%" valign="top">

<img src="docs/images/text-to-speech.png" alt="Text to Speech: a box for the script, then the language, the model and the voice, and the Make all button" />

### Text to Speech

Paste or write a script, or bring in an `.srt`, `.txt`, `.md` or `.docx`. Each sentence becomes a line, read in the voice you pick.

</td>
</tr>
<tr>
<td width="50%" valign="top">

<img src="docs/images/erase-screen.png" alt="The erase screen: a box drawn over the place where the burned-in subtitles are, ready to erase" />

### Erase burned-in subtitles

Box the subtitles, press **Erase**, and dub the clean video.

</td>
<td width="50%" valign="top">

<img src="docs/images/burn-in-screen.png" alt="Burn in subtitles: the dubbed video, a place for a subtitle file, and twelve looks to pick from" />

### Burn in subtitles

Put a subtitle file on a video in one of twelve looks.

</td>
</tr>
</table>

<details>
<summary>More screens</summary>

<br>

<img src="docs/images/home.png" alt="Home: five cards to start from, and a zone to drop a file on" />

<img src="docs/images/dub-agent.png" alt="The Dub Agent beside a finished dub, with example requests such as fixing the lines that run over" />

<img src="docs/images/models.png" width="60%" alt="Settings, Models: each model with its size, whether it is ready, and a button to download or remove it" />

</details>

- **Fix every line.** Change the words of one line and only that line's voice is remade. Or tell the **Dub Agent** "fix the lines that run over and remake their voices".
- **Download video.** Paste a link and the video is saved, ready for any of the tools above.
- **See it as it will be posted.** Preview the result the way TikTok, YouTube Shorts or Instagram Reels would show it, and change the ratio to 9:16, 16:9, 1:1 or 4:5.

## Two ways to dub

Before you press **Start dubbing**, **Choose a model** is a switch between two halves. Only the half you pick shows its fields.

<table>
<tr>
<td width="50%" valign="top">

### Step models

Pick a model for each of the four steps. Your pick is remembered for the next project.

| Step | Choices |
|---|---|
| Background separation | Demucs · Mel-Band RoFormer · Perso API |
| Speech-to-text | Whisper · Perso API |
| Translation | ChatGPT · Hunyuan (1.8B) · Gemma 3 (12B) · Gemini API |
| Text-to-speech | MOSS-TTS-Nano · Qwen3-TTS (1.7B) · OmniVoice |

With Demucs or Mel-Band RoFormer, Whisper, Hunyuan or Gemma 3, and any of the three voices, every step runs on your computer and the video does not leave it.

</td>
<td width="50%" valign="top">

### All-in-one dubbing model

One model does the whole dub: the Perso API. It needs a free [Perso API key](docs/configuration.md), uploads the video, and uses credits; the cost is shown before you start. Nothing more is downloaded to dub this way.

</td>
</tr>
</table>

Text to Speech picks from one list in the same way: **Fast model** and **Natural model** on your computer, or **Perso**.

## Hear the difference

Same clip, English → Korean, each tool cloning the speaker's voice. The third video plays VideoLingo, KrillinAI, Voice-Pro and VoiceStudio one after another, each named at the top.

<table>
<tr>
<td width="33%" align="center"><b>Original (English)</b></td>
<td width="33%" align="center"><b>PersoDub (Ours)</b></td>
<td width="33%" align="center"><b>Other tools</b></td>
</tr>
<tr>
<td width="33%">

https://github.com/user-attachments/assets/39589651-83fe-4673-91b4-fa078f0e523e

</td>
<td width="33%">

https://github.com/user-attachments/assets/c5b3e0a6-de2a-4026-bdcd-9b3c0f8d179a

</td>
<td width="33%">

https://github.com/user-attachments/assets/d6da4598-1f27-4eeb-8f23-5988a6582daa

</td>
</tr>
</table>

Listen for pacing: PersoDub fits the translation to the time instead of speeding the voice up, and plays a line faster (10% at most) only when it would run into the next one. The source files live in [docs/demo](docs/demo): [VideoLingo](https://github.com/Huanshere/VideoLingo), [KrillinAI](https://github.com/krillinai/KrillinAI), [Voice-Pro](https://github.com/abus-aikorea/voice-pro), [VoiceStudio](https://github.com/debpalash/VoiceStudio).

## Platforms

PersoDub runs on an Apple Silicon Mac or on 64-bit Windows 10/11. 16 GB of memory is recommended, and dubbing on the computer needs at least 8 GB. [Full table](docs/requirements.md)

<details>
<summary><b>macOS</b> (Apple Silicon)</summary>

<br>

Open the `.dmg` and drag **PersoDub** into Applications. It is signed and notarized, so it opens with a normal double-click, and it checks for updates on launch.

</details>

<details>
<summary><b>Windows</b> (64-bit, 10 or 11)</summary>

<br>

Run the `.exe`. It installs for your user account only. It is signed by ESTsoft Corp. A new release can still show SmartScreen's "Windows protected your PC" for a while: click **More info**, then **Run anyway**. [Details](INSTALL.md#windows).

An NVIDIA GPU is used when there is one. Without one PersoDub still dubs, more slowly.

</details>

## Get started

1. Download for [macOS](https://github.com/stronghamjji/PersoDub/releases/latest/download/PersoDub-1.2.0-arm64.dmg) or [Windows](https://github.com/stronghamjji/PersoDub/releases/latest/download/PersoDub-Setup-1.2.0.exe).
2. On Home, press **Dubbing** and drop in a video or an audio file, or paste a link.
3. Pick a language and press **Start dubbing**.

Start dubbing uses this computer by default and needs no key. To keep everything on your computer, leave **Choose a model** on **Step models** and set **Translation** to **Hunyuan** or **Gemma 3**. To dub with the Perso API instead, save a free [Perso API key](docs/configuration.md) and switch to **All-in-one dubbing model**.

First setup is under 1 GB. A Perso API dub downloads nothing more. The first dub on this computer downloads Python + PyTorch and the models: about 10 GB on a Mac, 17 GB on a Windows PC with an NVIDIA GPU, 9 GB without one. A local translator adds 1.6 to 10 GB and the subtitle eraser 4.4 to 9.3 GB, so keep 30 GB free, 40 GB on Windows with an NVIDIA GPU. **Settings → Models** shows what is on the computer and lets you download or remove each one.

**Updating from 0.8.4 or earlier?** Download and install the latest version once. From 0.8.5 on, PersoDub updates itself.

<details>
<summary>More install options</summary>

<br>

**From source** — [INSTALL.md](INSTALL.md) has the one-line install for a Mac, and [docs/development.md](docs/development.md) how to run the app while you work on it.

**Screen by screen** — a walkthrough is in [docs/usage.md](docs/usage.md).

</details>

### Install with your AI assistant

Paste this into Claude Code, Codex or any coding agent.

```text
Install PersoDub on this computer and check that it works.
Repository: https://github.com/stronghamjji/PersoDub

1. Check my OS, CPU, memory, free disk and GPU. PersoDub needs an Apple Silicon Mac
   or 64-bit Windows 10/11 and 30 GB of free disk (40 GB on Windows with an NVIDIA GPU);
   16 GB of memory is recommended, and dubbing on this computer needs at least 8 GB.
   If this computer falls short, say so and stop.
2. Install the latest release for my OS:
   https://github.com/stronghamjji/PersoDub/releases/latest
   On Windows, SmartScreen may warn about a new release: More info, then Run anyway.
3. Open PersoDub and wait for the first setup (under 1 GB).
4. Start dubbing uses this computer by default and needs no key. Ask me if I want
   a free Perso API key, for better transcription or the Perso API. If yes, open
   https://perso.ai/dubbing?utm_source=desktop_app_github&utm_medium=desktop-app&utm_campaign=desktop_app&utm_content=install_prompt
   then open PersoDub's Settings so I can paste the key in myself. Never ask to see it.
   For a Perso API dub, set Choose a model to All-in-one dubbing model.
5. Dub one video under a minute with me. Before a first dub on this computer, tell me
   the download size (9-17 GB).
   If I pick ChatGPT for translation, I sign in myself. A free account is enough.
6. Report the version, where projects are saved, and how to reopen the app.
Finish the setup, not just a plan. Tell me any step you could not do.
```

## Documentation

| Need | Start here |
|---|---|
| A screen-by-screen walkthrough | [docs/usage.md](docs/usage.md) |
| What my computer needs, and how much it downloads | [docs/requirements.md](docs/requirements.md) |
| Which languages each model speaks | [docs/languages.md](docs/languages.md) |
| Keys, translators and other settings | [docs/configuration.md](docs/configuration.md) |
| What is sent, and what stays on the computer | [docs/privacy.md](docs/privacy.md) |
| Answers to common questions | [docs/faq.md](docs/faq.md) |
| How it works inside | [Architecture](docs/architecture.md) · [Pipeline](docs/architecture.md#2-the-dubbing-pipeline) · [Comparison](docs/comparison.md) · [Roadmap](docs/roadmap.md) |
| Building it or sending a change | [INSTALL.md](INSTALL.md) · [Development](docs/development.md) · [Contributing and security](docs/contributing.md) |

## Why PersoDub

- **646 languages, on your own computer.** Pick OmniVoice under **Text-to-speech** (an optional download, for personal, non-commercial use) and dub into every language it speaks. With the Perso API, 100+. [Full list](docs/languages.md)
- **Your footage can stay yours.** PersoDub dubs on this computer by default. With Whisper and a local translator, none of it leaves. The Perso API, if you choose it, uploads the video.
- **Fix any line after the dub.** Change the words, the speaker or the voice of one line and only that line is remade. Cut on the timeline, or tell the Dub Agent what to fix.
- **Fits the words to the time.** Other tools speed the audio up. On this computer, PersoDub fits the translation instead, and speeds a line up (10% at most) only when it would run into the next one.
- **Voice cloning, not narration.** Each speaker still sounds like themselves.
- **Everything else is kept.** Music and effects stay. The translated `.srt` comes with the video, or burn it in, in the look you pick.

## License and responsible use

PersoDub is released under the [AGPL-3.0](LICENSE). Some models have terms of their own; OmniVoice, for one, is for personal, non-commercial use. Dub only voices you have the right to use: [Responsible use](docs/responsible-use.md) · [Acknowledgements](docs/acknowledgments.md).
