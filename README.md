<p align="center">
  <img src="docs/images/icon.png" width="96" alt="PersoDub" />
</p>

<h1 align="center">PersoDub</h1>

<p align="center"><strong>Now you can speak 646 languages in your own voice.</strong></p>

<p align="center">PersoDub is a free, open-source and local-first alternative to ElevenLabs, HeyGen and Rask AI for Mac and Windows.</p>

<p align="center">
  <a href="https://github.com/stronghamjji/PersoDub/releases/latest"><strong>Download</strong></a> ·
  <a href="#hear-the-difference">Hear it</a> ·
  <a href="docs/usage.md">Guide</a> ·
  <a href="docs/faq.md">FAQ</a>
</p>

<p align="center">
  <img src="docs/images/dark-finished-dub.jpg" width="100%" alt="A finished dub: the script line by line, the dubbed video and its timeline" />
</p>

## What you can do

<table>
<tr>
<td width="50%" valign="top">
<img src="docs/images/dark-dub-setup.jpg" alt="Dubbing: choose the models and a language, then start" />
<p><strong>Video dubbing</strong><br>Translate and dub a video in the speaker's own voice.</p>
</td>
<td width="50%" valign="top">
<img src="docs/images/dark-erase-subtitles.jpg" alt="Erase subtitles: the video with its old subtitles gone" />
<p><strong>Subtitle removal</strong><br>Remove the subtitles that are already in the original video.</p>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<img src="docs/images/dark-burn-in.jpg" alt="Burn in subtitles: twelve looks to pick from" />
<p><strong>Subtitles</strong><br>Choose one of 12 subtitle styles and add subtitles to your video.</p>
</td>
<td width="50%" valign="top">
<img src="docs/images/dark-text-to-speech.jpg" alt="Text to Speech: a script and a voice" />
<p><strong>Text to speech</strong><br>Turn a script into speech in the voice you choose, and add audio tags to shape the delivery.</p>
</td>
</tr>
</table>

- **Video download**: Paste a link to download a video and start dubbing it.
- **Line editing**: Rewrite a single line and dub only that line again.
- **More languages**: Add another language to a video you have already dubbed.
- **Local models**: Choose a model for each step and run it on your own computer.

## Hear the difference

<table>
<tr>
<td width="33%" align="center"><b>Original (English)</b></td>
<td width="33%" align="center"><b>PersoDub (Korean)</b></td>
<td width="33%" align="center"><b>Other tools (Korean)</b></td>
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

<sub>Other tools, in order: <a href="https://github.com/Huanshere/VideoLingo">VideoLingo</a>, <a href="https://github.com/krillinai/KrillinAI">KrillinAI</a>, <a href="https://github.com/abus-aikorea/voice-pro">Voice-Pro</a>, <a href="https://github.com/debpalash/VoiceStudio">VoiceStudio</a>.</sub>

## Privacy

PersoDub dubs videos on your computer by default, with no account or API key.
Your work goes online only when you choose ChatGPT, Gemini or the Perso API. [See what is sent and when](docs/privacy.md)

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

[Settings and keys](docs/configuration.md) · [Comparison](docs/comparison.md) · [Roadmap](docs/roadmap.md) · [Build from source](INSTALL.md) · [Contribute](docs/contributing.md) · [Report a problem](https://github.com/stronghamjji/PersoDub/issues)

## License

[AGPL-3.0](LICENSE). Some models have their own terms: OmniVoice is for personal, non-commercial use. Dub only voices you have the right to use. [Responsible use](docs/responsible-use.md) · [Acknowledgements](docs/acknowledgments.md)

## Disclaimer

Do not use PersoDub to clone a voice without permission, to impersonate anyone, to deceive or defraud people, or for anything else that is illegal or unethical. You are responsible for following the laws and regulations where you are, and for holding the rights to the voices and videos you use. What you make with PersoDub, and how it is used, is your responsibility: the developers are not liable for misuse, and the software comes with no warranty, as its license says. We support the responsible development and use of AI.
