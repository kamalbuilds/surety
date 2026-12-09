#!/bin/bash
# usage: tts.sh <id> <text> <outdir>  Deepgram Aura-2, key from ~/.config/deepgram/key.txt (never printed)
K=$(cat ~/.config/deepgram/key.txt)
curl -s -X POST "https://api.deepgram.com/v1/speak?model=aura-2-thalia-en&encoding=linear16&sample_rate=24000&container=wav" -H "Authorization: Token $K" -H "Content-Type: application/json" -d "$(python3 -c 'import json,sys;print(json.dumps({"text":sys.argv[1]}))' "$2")" -o "$3/$1.raw.wav"
ffmpeg -y -loglevel error -i "$3/$1.raw.wav" -af "loudnorm=I=-19:TP=-1.5:LRA=7" -ar 24000 -ac 1 "$3/$1.wav" && rm "$3/$1.raw.wav"
