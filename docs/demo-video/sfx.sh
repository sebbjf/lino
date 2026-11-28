#!/bin/sh
# Synthesizes the demo's sound effects into assets/ (ffmpeg only, no downloads).
set -e
cd "$(dirname "$0")/assets"
gen() { ffmpeg -v error -y -f lavfi -i "aevalsrc=$1:s=48000:d=$2" -af "$3" "$4"; }

# grab: short bright tick
gen '0.5*sin(2*PI*1500*t)*exp(-t*120)+0.15*(random(1)*2-1)*exp(-t*400)' 0.08 'highpass=f=600' grab.wav
# drop: soft "thock", pitch falls 420 -> 120 Hz
gen '0.9*sin(2*PI*(120*t+10*(1-exp(-30*t))))*exp(-t*16)+0.25*(random(2)*2-1)*exp(-t*300)' 0.3 'lowpass=f=3000' drop.wav
# key: keyboard click
gen '(random(3)*2-1)*exp(-t*180)' 0.06 'highpass=f=1800,volume=0.7' key.wav

# cascade: 12 bubbly pops, 70 ms apart, each a little higher
in='' mix=''
for k in $(seq 0 11); do
  f=$(awk "BEGIN{print 520*1.06^$k}")
  ffmpeg -v error -y -f lavfi -i "aevalsrc=0.6*sin(2*PI*($f*t+$f*5*t*t))*exp(-t*35):s=48000:d=0.15" pop$k.wav
  in="$in -i pop$k.wav"
  mix="$mix[$k]adelay=$((k * 70))[p$k];"
done
labels=$(seq -s '' -f '[p%g]' 0 11)
ffmpeg -v error -y $in -filter_complex "${mix}${labels}amix=inputs=12:normalize=0" cascade.wav
rm pop*.wav
