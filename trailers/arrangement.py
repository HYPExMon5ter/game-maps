"""One continuous passage of a separate licensed recording per picture edit.

In and fade times are seconds at the recording's original speed.
See the generated Music.md for credits, use conditions and source pages.
"""
from dataclasses import dataclass

from edits import MIX


@dataclass(frozen=True)
class Cue:
    asset: int
    title: str
    artist: str
    listing: str
    start: float
    attack: float
    release: float
    fingerprint: str

    @property
    def path(self):
        return MIX/'music'/f'{self.asset}.mp3'

    @property
    def page(self):
        return f'https://mixkit.co/free-stock-music/{self.listing}/'


MAGANA = 'Alejandro Magaña (A. M.)'
RAMIR = 'Michael Ramir C.'
TRACKS = {
    # Use the second build all the way through the final sustained chord.
    'all': Cue(173, 'Better Times are Coming', MAGANA, 'synthwave',
               34.035, .110, 1.76, '9606a32daac982a5'),
    'forest': Cue(134, 'Deep Techno Ambience', MAGANA, 'mood/driving',
                  15.395, .145, 3.15, 'b873f8373c4d1cf1'),
    'norse': Cue(680, 'Epical Drums 05', 'Grigoriy Nuzhny', 'tag/action',
                 47.08, .38, 2.9, 'bb2ba182bcf8ac8a'),
    'park': Cue(158, 'Happy Times', MAGANA, 'mood/driving',
                53.945, .095, 1.36, '2b5bb1c0e47e765c'),
    # Finish before the high guitar feedback on the original record.
    'crew': Cue(1121, 'Traitor', RAMIR, 'tag/action',
                81.75, .17, 3.55, '23c1359fe42e580b'),
    'mist': Cue(846, "I Won't surrender", RAMIR, 'tag/cinematic',
                32.06, .18, 3.45, 'f808de57c5ac1da5'),
    'raft': Cue(48, 'Ride the Waves', 'Ahjay Stelino', 'rock',
                63.93, .18, 2.98, 'b6952d047e8a094a'),
    'dive': Cue(131, 'Sun in Your Eyes', MAGANA, 'synthwave',
                47.9, .26, 3.45, '489db9cbe3ae805b'),
    'spot': Cue(107, 'Atoms in Peace', MAGANA, 'electronic',
                121.55, .18, 1.68, 'e86dde0cc740c75e'),
    'vertical': Cue(471, 'Rising Forest', 'Diego Nava', 'mood/driving',
                    15.37, .15, 1.72, '4c2ebb1c5e7e9271'),
}
