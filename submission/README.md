# Surety demo film

- Final: submission/surety-demo-v2.mp4 (2:51, 1920x1080, -19.2 LUFS, burned-in captions, voiceover in the maker's cloned voice from Chatterbox, one clip per breath group, every clip checked by Whisper)
- Script: submission/script.md (one sentence, VO and on-screen per scene)
- Tooling: submission/tools (CDP capture of the running app in the deepsurge profile, caption renderer, TTS), submission/scenes (mechanism, badge, production-path scenes)

## Scenes and transactions shown
- s03, s04: clean run, job 14: quote e48d212a, open 6d9b9e99, deliver e9761987, approve fd150b75 (all on ccdexplorer.io/testnet)
- s06 to s09: bad run, job 16: quote e1881e9c, open 107735d6, deliver d19bfadd, contest 84c34ccc, decide a9ed67c3 (Refund)
- s10: CCDExplorer page of decide tx a9ed67c3 (Function decide, job_id 16, outcome Refund)
- s05: badge-check responses for agents 2163 and 2164 (live), escrow contract <13367,0> page
- s01, s12: job board, jobs 23 (clean, quote bc9304bf) and 16

## v2 additions
- s03: the quote fee is 0.1 EUDemo, a Protocol-Level Token, tx 7c791aeb62 on ccdexplorer.io/testnet (PLT transfer, sponsored), with the allow-list transaction e5510eebaa
- s09: Re-run the dispute reads the contract straight from a Concordium node in the browser
- s11: live app https://surety-czkn.onrender.com and the one-line MCP command
- Voice: submission/voice (script.txt, human_voice_cpu.py), tools/yt_finish.mjs for the unlisted YouTube upload
