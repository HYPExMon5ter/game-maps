"""Short synthesized taps for interface actions in the video edits."""
from functools import lru_cache

import numpy as np
from scipy import signal

SR = 48000
TAU = np.pi * 2


def clock(seconds):
    return np.arange(round(seconds * SR), dtype='f') / SR


def shape(t, attack=.002, release=.025):
    return np.minimum(t / attack, 1) * np.minimum(t[::-1] / release, 1)


def band(x, low, high, order=2):
    return signal.sosfilt(signal.butter(order, (low, high), fs=SR, btype='bandpass', output='sos'), x).astype('f')


def noise(rng, t, low, high):
    x = band(rng.standard_normal(len(t), dtype='f'), low, high)
    return x / max(.001, x.std())


def phase(t, f, bend, speed):
    return TAU * (t*f + bend*(1-np.exp(-t*speed)))


@lru_cache(192)
def drum(name, kit, variant=0):
    """Each kit has its own tuning and a small round robin for the skins and noise."""
    rng = np.random.default_rng(9311 + kit*110 + variant)
    pitch = (1.0, .98, .9, 1.13, .955, .92, 1.055, 1.07)[kit]
    pitch *= 1 + (variant-1) * .008
    if name in ('snare', 'rim'):
        t = clock(.39)
        f = pitch*(192 if name == 'snare' else 381)
        dry = name == 'rim'
        p = phase(t, f, .56, 92)
        head = (np.sin(p) + .41*np.sin(1.61*p) + .29*np.sin(2.12*p))*np.exp(-(58 if dry else 22)*t)
        stick = noise(rng,t,1300,5700)*np.exp(-142*t)
        wires = .27*noise(rng,t,540,8500) + .14*noise(rng,t,4290,12500)
        hiss = wires*(np.exp(-(17+kit%3)*t)+.26*np.exp(-64*t))
        return np.tanh(.89*head + .3*stick + (.22 if dry else 1.52)*hiss)*shape(t,.00036,.03)
    if name in ('low','mid','high','slap','wood'):
        f = {'low':85,'mid':121,'high':161,'slap':235,'wood':462}[name]*pitch
        t = clock(.69)
        p = phase(t,f,.94,32)
        decay = 8 + f*.033
        skin = np.sin(p)+.38*np.sin(p*1.544)*np.exp(-18*t)+.2*np.sin(p*2.34)*np.exp(-29*t)
        slap = noise(rng,t,640,4460)*np.exp(-75*t)
        return np.tanh(1.3*skin*np.exp(-decay*t)+.31*slap)*shape(t,.0006,.06)
    raise KeyError(name)
