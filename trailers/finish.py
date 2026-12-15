"""Prepare compact web copies, poster frames and a local publication guide. Nothing is uploaded."""
from edits import *
from arrangement import TRACKS
import json,subprocess,sys
COMPACT=OUT/'compact'
STILLS=OUT/'posters'
NOTES=OUT/'Publishing.md'
ORDER=['all',*HERO]
LINK='https://github.com/HYPExMon5ter/game-maps'
TAGLINES={
 'all':('Game Maps | Find your way without leaving the game',
        'Too many pins? Filter a crowded map down to the resource you need. Press M to search for gear, track a waypoint and follow a route underground. Save a note for later and check off what you found. Game Maps is a free in-game overlay for Windows. Available features vary by game.'),
 'forest':('Sons of the Forest | 3D caves, gear and routes with Game Maps',
        'Find the rebreather, see where cave tunnels cross and follow rope and dive cues. Check on Kelvin, send him for logs and track your bag after a death.'),
 'norse':('Valheim | Find boss altars, traders and biomes with Game Maps',
        'Game Maps draws your own world as it loads. Filter down to boss altars, scout Haldor’s possible locations and track the closest swamp. Turn on fog of war to discover the rest at your own pace.'),
 'park':('Grounded 2 | Find resources, keys and optical disks with Game Maps',
        'Search Brookhollow Park for the Frostbitten Key, narrow the view to mint shards and see which optical disks are left. The map also covers the Abyss. For the Steam version on Windows.'),
 'crew':('Sunkenland | Plan a scavenging run with Game Maps',
        'Find iron ore, inspect Metal Mine and check what’s left to scavenge. Set a reminder, scout a trading post and give your crew orders.'),
 'mist':('Enshrouded | 3D terrain, Ancient Spires and vaults with Game Maps',
        'Read the slopes of Embervale in 3D, locate the Blacksmith’s vault and reveal underground chests. Track your progress across the spires and vaults.'),
 'raft':('Stranded Deep | Find land, wrecks and boss arenas with Game Maps',
        'See the islands in your save, set a course for the nearest land and return to wrecks you’ve passed. Count the islands you’ve visited, locate a boss arena and plot your escape.'),
 'dive':('Subnautica 2 | Map the seabed and find blueprints with Game Maps',
        'Check wreck depths, track Tadpole fragments and find oxygen sources. Switch to a 3D view for a closer look at the seabed. For the Steam version on Windows.')}
def run(args):
    subprocess.run(['ffmpeg','-nostdin','-y','-hide_banner','-v','error',*map(str,args)],check=True)
def newer(dest,src):
    return dest.is_file() and dest.stat().st_mtime>=src.stat().st_mtime
def package(k):
    folder=OUT/'ads' if k in ADS else OUT
    original=folder/(slug(k)+'.mp4')
    if not original.exists():return
    print('Packaging',k,flush=True)
    for group in ('compact','posters'):
        (folder/group).mkdir(parents=True,exist_ok=True)
    poster=folder/'posters'/(slug(k)+'.jpg')
    size='720:1280' if k=='vertical' else '1280:720'
    if not newer(poster,original):
        if k=='all':
            from poster import cover
            cover(poster)
        else:
            at=next((t+1.75 for t,s in timed(k) if s.layout=='title'),2.57)
            run(['-ss',at,'-i',original,'-frames:v','1','-vf','scale='+size+':flags=lanczos','-q:v','2','-update','1',poster])
    copy=folder/'compact'/original.name
    if not newer(copy,original):
        tmp=MIX/(slug(k)+'.web.mp4')
        run(['-i',original,'-vf','scale='+size+':flags=lanczos','-map','0:v:0','-map','0:a:0',
            '-c:v','libx264','-threads','6','-preset','veryfast','-profile:v','high','-crf','19',
            '-maxrate','3000k','-bufsize','5100k','-g','60','-pix_fmt','yuv420p','-c:a','copy',
            '-movflags','+faststart',tmp])
        tmp.replace(copy)
    print(copy.name,round(copy.stat().st_size/1e6,2),'MB',flush=True)


def films_and_cuts():
    cuts={'':'New music'}
    for path,label in [('../v3/','Previous music'),('../v2/','Second cut'),('../','Original')]:
        if all((OUT/path/part/(slug(k)+ext)).is_file() for k in ORDER
               for part,ext in (('', '.mp4'),('compact','.mp4'),('posters','.jpg'))):
            cuts[path]=label
    titles={'all':'Game Maps showcase','spot':'Landscape ad','vertical':'Vertical ad'}
    films=[]
    for k in [*ORDER,*ADS]:
        lengths={'':duration(k)}
        for path in cuts:
            if not path:continue
            folder=OUT/path/('ads' if k in ADS else '')
            video=folder/(slug(k)+'.mp4')
            if video.exists() and (folder/'compact'/video.name).exists():
                lengths[path]=float(subprocess.check_output(['ffprobe','-v','error','-show_entries',
                    'format=duration','-of','csv=p=0',str(video)]))
        films.append(dict(title=titles.get(k,NAMES.get(k)),file=slug(k),duration=lengths,
                          ad=k in ADS,portrait=k=='vertical'))
    return films,cuts


def guide():
    films,cuts=films_and_cuts()
    features=chapters()
    player=(HERE/'player.html').read_text(encoding='utf8')
    player=player.replace('__FILMS__',json.dumps(films)).replace('__CHAPTERS__',json.dumps(features))
    player=player.replace('__CUTS__',json.dumps(cuts))
    (OUT/'Watch.html').write_text(player,encoding='utf8')
    music=['# Game Maps music credits','',
        'Each video uses a continuous excerpt from one recording at its original tempo. The small interface sounds were created separately for Game Maps.','',
        '| Video | Music | Artist |','| --- | --- | --- |']
    for film,key in zip(films, [*ORDER,*ADS]):
        cue=TRACKS[key]
        music.append(f"| {film['title']} | [{cue.title}]({cue.page}) | {cue.artist} |")
    music.extend(['','The [Mixkit Stock Music Free License](https://mixkit.co/license/modal/musicFree/) covers use in YouTube videos, social posts and online marketing ads. See the [Mixkit terms](https://mixkit.co/terms/) for the full conditions.','',
        'Keep the music with the videos. Do not redistribute the recordings on their own, register them with Content ID or use them in a game or a TV or radio broadcast. These terms apply to the music. Rights to the game imagery are separate.','',
        'If you receive a music claim, the license page gives contact information for Mixkit support.'])
    (OUT/'Music.md').write_text('\n'.join(music)+'\n',encoding='utf8')
    lines=['# Game Maps video kit','',
        '[Music credits and license](Music.md) · [Watch with new music](Watch.html)','',
        '[Read the research and editing notes](Research.md) · [Compare all versions in the player](Watch.html)','',
        'For the project homepage or a YouTube introduction, start with the [64-second showcase](Game-Maps-Showcase.mp4). It shows the overlay in use without committing to a fixed game list. Game-specific videos are shorter and include some late-game locations.','',
        '## Short ads','',
        'The 15-second edits have separate framing and typography. Both include music, a muted viewing option in the player, and a GitHub call to action.','',
        '- [Landscape](ads/Game-Maps-15s-Landscape.mp4) · [Compact](ads/compact/Game-Maps-15s-Landscape.mp4) · [Thumbnail](ads/posters/Game-Maps-15s-Landscape.jpg)',
        '- [Portrait](ads/Game-Maps-15s-Vertical.mp4) · [Compact](ads/compact/Game-Maps-15s-Vertical.mp4) · [Thumbnail](ads/posters/Game-Maps-15s-Vertical.jpg)','',
        'Suggested caption — Find the one pin you need. Open Game Maps in-game and plan your next move. Free for Windows at [GitHub Releases]('+LINK+'/releases/latest).','',
        '## Where to use each file','',
        '[Watch the revised trailers](Watch.html) and switch between 1080p and 720p. In the main video, jump straight to the feature you want to see. The player also offers the first cuts when the original files are present.','',
        'Use the full-size files at the top of this folder for YouTube and ads. The compact folder contains the same cuts at 720p. The posters folder has one 1280 × 720 title frame per video. Each file has a matching name across the three locations.',
        '', 'For the GitHub README, follow the existing showcase format. Once a video is live, use its watch link around the matching poster. Keep the original video files outside the source history.',
        '', '## Suggested YouTube titles and descriptions','',
        'The following copy is ready to adapt for the individual uploads. The game-specific clips show locations that some players may prefer to discover themselves.','']
    for k in ORDER:
        title,description=TAGLINES[k]
        lines.extend(['### '+title,'',description,'','Get Game Maps for Windows 10 or 11 at '+LINK+'/releases/latest',''])
        if k=='all':
            cue_list = features
            lines+=['```text',*[stamp(t)+' '+title for t,title in cue_list],'```','']
        lines.extend([f'Music by {TRACKS[k].artist} — {TRACKS[k].title} via Mixkit.',''])
        lines.extend(['Game Maps is an independent fan project. It is unaffiliated with the game publishers and developers.',''])
        lines+=['[Full video]('+slug(k)+'.mp4) · [Compact copy](compact/'+slug(k)+'.mp4) · [Poster](posters/'+slug(k)+'.jpg) · '+stamp(duration(k)),'']
    lines+=['## Production notes','',
        'The cuts combine new runs of the Game Maps interface with existing in-game captures. The UI runs on local maps with a temporary selection, notes and checklist state. Some maps reveal late-game locations. The footage does not document new playthroughs or multiplayer tests.',
        '', 'This edition uses licensed instrumental recordings and original interface sounds. See [music credits and terms](Music.md). The games, names and artwork remain their owners’ material. Paid advertising rights to the game imagery have not been verified.']
    (OUT/'Research.md').write_text((HERE/'Research.md').read_text(encoding='utf8'),encoding='utf8')
    NOTES.write_text('\n'.join(lines)+'\n',encoding='utf8')
if __name__=='__main__':
    COMPACT.mkdir(parents=True,exist_ok=True);STILLS.mkdir(exist_ok=True)
    for k in (sys.argv[1:] or [*ORDER,*ADS]):package(k)
    if all((COMPACT/(slug(k)+'.mp4')).exists() for k in ORDER) and all(
            (OUT/'ads'/'compact'/(slug(k)+'.mp4')).exists() for k in ADS):
        guide()
