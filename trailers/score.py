"""Lay unbroken music against picture and add only the on-screen action sounds."""
from hashlib import sha256
import re
import subprocess
import sys

import numpy as np
import soundfile as sf
from scipy import ndimage, signal
from scipy.io import wavfile

from arrangement import TRACKS
from edits import MIX, duration, timed
from instruments import SR, clock, drum, noise, shape

TARGET_LUFS = -15.2
CUE_LEVEL = .92


def passage(cue, count):
    if not cue.path.exists():
        raise FileNotFoundError(f'Get {cue.title} from {cue.page} and save it as {cue.path}')
    if not sha256(cue.path.read_bytes()).hexdigest().startswith(cue.fingerprint):
        raise ValueError(f'Recheck the arrangement against the changed source for {cue.title}')
    rate = sf.info(cue.path).samplerate
    x, rate = sf.read(cue.path, start=round(cue.start*rate),
                      frames=round(count*rate/SR), dtype='float32', always_2d=True)
    if rate != SR:
        x = signal.resample_poly(x, SR, rate, axis=0)
    if x.shape != (count, 2):
        raise ValueError(f'Need a complete stereo passage of {count/SR} seconds for {cue.title}')
    return x


def action_sounds(key, count):
    # No percussion beds, transition hits or chapter stingers.
    sounds = np.zeros((count,2), 'f')
    kit = list(TRACKS).index(key) % 8
    rng = np.random.default_rng(47 + kit)

    def click(at, volume, pan=0., sound='wood'):
        start = round(at*SR)
        tap = drum(sound, kit, int(rng.integers(3)))
        t = clock(.048)
        keypress = noise(rng, t, 720, 5400)*shape(t,.001,.043)
        x = tap[:len(t)]*.67*shape(t,.0006,.010) + keypress*.23
        sounds[start:start+len(t)] += volume*x[:,None]*np.sqrt([1-pan,1+pan])

    for at, shot in timed(key):
        if shot.source == 'isolate':
            click(at+.84, .136, -.12, 'rim')
            click(at+1.5+.875*(shot.dur-1.98), .139, .15)
        elif shot.source == 'openmap':
            click(at+1.24, .171, 0., 'rim')
            click(at+1.327, .078)
        elif shot.source in ('writing','search'):
            length = 1.6 if shot.source=='writing' else 1.12
            for t in (.04,.13,.26,.38,.58,.72,.84,.98):
                click(at+.28+t*length, rng.uniform(.054,.095), rng.uniform(-.13,.13))
            if shot.source=='writing':
                click(at+2.58,.128,.09,'rim')
        elif shot.source == 'found':
            click(at+1.53,.157,.12)
    return sounds


def integrated(audio):
    cmd = ['ffmpeg','-nostdin','-hide_banner','-nostats','-f','f32le','-ar',str(SR),
           '-ac','2','-i','pipe:0','-af','ebur128=framelog=verbose','-f','null','-']
    report = subprocess.run(cmd,input=audio.astype('<f4',copy=False).tobytes(),
                            capture_output=True,check=True).stderr.decode(errors='replace')
    return float(re.findall(r'I:\s+([-0-9.]+) LUFS',report)[-1])


def score(key):
    cue = TRACKS[key]
    count = round(duration(key)*SR)
    music = passage(cue, count)
    # A single static trim preserves the natural crescendos between action beats.
    trim = TARGET_LUFS - integrated(music)
    music *= 10**(trim/20)
    music += action_sounds(key, count)*CUE_LEVEL
    for region, seconds in ((music, cue.attack), (music[::-1], cue.release)):
        n = round(seconds*SR)
        region[:n] *= np.sin(np.linspace(0,np.pi/2,n))[:,None]**2

    # Catch brief transients with a linked gain envelope and room for AAC overshoot.
    peak = np.max(np.abs(music), axis=1)
    ceiling = ndimage.maximum_filter1d(peak, size=3841, origin=960)
    attenuation = np.minimum(1., .782/np.maximum(ceiling,.001))
    attenuation = ndimage.uniform_filter1d(attenuation, size=1153)
    music *= attenuation[:,None]
    assert np.isfinite(music).all() and np.max(np.abs(music)) < .8
    wavfile.write(MIX/(key+'.wav'), SR, np.rint(music*32767).astype('int16'))
    print(f'{key:9} {cue.title:28} {cue.start:.3f} to {cue.start+count/SR:.3f}, '
          f'trim {trim:+.1f} dB, limited {np.mean(attenuation<.999)*100:.1f}% of samples',flush=True)


if __name__=='__main__':
    for key in sys.argv[1:] or TRACKS:
        score(key)
