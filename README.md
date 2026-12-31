<p align="center">
  <img src="docs/images/icon.png" width="96" alt="PersoDub" />
</p>

<h1 align="center">PersoDub</h1>

<p align="center"><strong>Agentic Dubbing Is All You Need</strong></p>

<p align="center">PersoDub is a free, open-source and local-first alternative to ElevenLabs, HeyGen and Rask AI for Mac and Windows.</p>

<p align="center">
  <a href="https://github.com/stronghamjji/PersoDub/releases/latest"><strong>Download</strong></a> ·
  <a href="docs/usage.md">Guide</a> ·
  <a href="docs/faq.md">FAQ</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License" /></a>
  <a href="docs/requirements.md"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-lightgrey.svg" alt="Platform" /></a>
  <a href="docs/languages.md"><img src="https://img.shields.io/badge/languages-646-orange.svg" alt="Languages" /></a>
  <a href="https://github.com/stronghamjji/PersoDub/releases"><img src="https://img.shields.io/github/v/release/stronghamjji/PersoDub?color=green" alt="Version" /></a>
  <a href="docs/privacy.md"><img src="https://img.shields.io/badge/privacy-footage%20can%20stay%20local-brightgreen.svg" alt="Privacy" /></a>
  <a href="https://discord.com/invite/6YHkFxJwNn"><img src="https://img.shields.io/badge/Discord-Join%20the%20community-5865F2?logo=discord&logoColor=white" alt="Join the PersoDub Discord" /></a>
</p>

<p align="center">
  <a href="https://github.com/stronghamjji/PersoDub/releases/latest/download/PersoDub-1.3.0-arm64.dmg"><img src="https://img.shields.io/badge/Download-macOS%20(.dmg)-000000?style=for-the-badge&logo=apple&logoColor=white" alt="Download for macOS" /></a>
  <a href="https://github.com/stronghamjji/PersoDub/releases/latest/download/PersoDub-Setup-1.3.0.exe"><img src="https://img.shields.io/badge/Download-Windows%20(.exe)-0078D4?style=for-the-badge&logo=windows&logoColor=white" alt="Download for Windows" /></a>
</p>

<p align="center">
  <img src="docs/images/dark-tour.gif" width="100%" alt="A tour of PersoDub: the Dub Agent, video dubbing, subtitle removal, subtitles and text to speech" />
</p>

## Agentic dubbing

- **Just ask**: Tell the Dub Agent what you want in plain words. There is no tool to learn.
- **Dub a folder**: Ask it to dub every video in a folder.
- **Use it from Claude**: Connect PersoDub to Claude over MCP and ask from Claude. [How to connect](docs/usage.md#settings)

## What you can do

<table>
<tr>
<td width="50%" valign="top">
<p><strong>Video dubbing</strong><br>Translate and dub a video in the speaker's own voice.</p>
</td>
<td width="50%" valign="top">
<p><strong>Subtitle removal</strong><br>Remove the subtitles that are already in the original video.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<p><strong>Subtitles</strong><br>Choose one of 12 subtitle styles and add subtitles to your video.</p>
</td>
<td width="50%" valign="top">
<p><strong>Text to speech</strong><br>Turn a script into speech in the voice you choose, and add audio tags to shape the delivery.</p>
</td>
</tr>
</table>

- **Video download**: Paste a link to download a video and start dubbing it.
- **Line editing**: Rewrite a single line and dub only that line again.
- **More languages**: Add another language to a video you have already dubbed.
- **Local models**: Choose a model for each step and run it on your own computer.

## Get started

1. [Download PersoDub](https://github.com/stronghamjji/PersoDub/releases/latest) for Mac or Windows.
2. Add a video file or paste a link.
3. Choose a language and press **Start dubbing**.

PersoDub runs on an Apple Silicon Mac or 64-bit Windows 10/11 with 8 GB of memory and 30 GB of free space, or 40 GB with an NVIDIA GPU. The first dub downloads 9 to 17 GB of models. [Requirements](docs/requirements.md)

<details>
<summary><b>Models you can choose</b></summary>
<br>

| Step | Choices |
|---|---|
| Background separation | Demucs · Mel-Band RoFormer · Perso API |
| Speech-to-text | Whisper · Perso API |
| Translation | Hunyuan · Gemma 3 · ChatGPT · Gemini API |
| Text-to-speech | MOSS-TTS-Nano · Qwen3-TTS · OmniVoice |
| All in one | Perso API |

OmniVoice speaks all 646 languages. [Languages by model](docs/languages.md)

</details>

<details>
<summary><b>Install with your AI assistant</b></summary>
<br>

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

</details>

## Go deeper

[Privacy](docs/privacy.md) · [Settings and keys](docs/configuration.md) · [Comparison](docs/comparison.md) · [Roadmap](docs/roadmap.md) · [Build from source](INSTALL.md) · [Contribute](docs/contributing.md) · [Report a problem](https://github.com/stronghamjji/PersoDub/issues)

## License & responsible use

[AGPL-3.0](LICENSE) covers the app, including commercial use under its terms. Models have their own licences ([list](NOTICE)), and some, such as OmniVoice, are for personal, non-commercial use only. Clone a voice only with its owner's permission. Details: [Responsible use](docs/responsible-use.md).

## Disclaimer

Do not use PersoDub for unauthorized voice cloning, impersonation, fraud or any other illegal or unethical activity. You are responsible for following the laws and regulations where you are. The developers are not liable for misuse of PersoDub, and support the responsible development and use of AI.
