"""Exercise local file playback, chapter seeks, both resolutions and the media links."""
from playwright.sync_api import sync_playwright
from edits import OUT, HERO, ADS, duration, slug, chapters
from finish import films_and_cuts


def loaded(page, width, seconds):
    page.wait_for_function(
        "([w, d]) => { const v=document.querySelector('video'); "
        "return v.readyState >= 2 && v.videoWidth === w && Math.abs(v.duration-d) < .1 }",
        arg=[width, seconds], timeout=18000,
    )


with sync_playwright() as pw:
    browser = pw.chromium.launch(channel='msedge', headless=True)
    page = browser.new_page(viewport={'width': 1440, 'height': 880})
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.goto((OUT/'Watch.html').as_uri())
    loaded(page, 1920, duration('all'))
    films,cuts=films_and_cuts()
    assert page.locator('aside button').count() == len(films)
    assert page.locator('nav button').count() == len(chapters())
    assert page.locator('#compare').is_visible() == (len(cuts)>1)
    assert page.locator('#version option').count()==len(cuts)
    video = page.locator('video')
    for i, (t, title) in enumerate(chapters()):
        button = page.locator('nav button').nth(i)
        assert title in button.inner_text()
        button.click()
        video.evaluate("v => v.pause()")
        page.wait_for_function("t => { const v=document.querySelector('video'); return !v.seeking && Math.abs(v.currentTime - t)<.6 }", arg=t)
    print('All chapter jumps passed')
    for i, key in enumerate(['all', *HERO, *ADS]):
        film = films[i]
        page.locator('aside button').nth(i).click()
        w=1080 if film['portrait'] else 1920
        loaded(page,w,duration(key))
        assert video.evaluate("v => v.src").endswith(slug(key)+'.mp4')
        assert page.locator('nav').is_visible()==(key=='all')
        assert page.locator('#compare').is_visible()==(len(film['duration'])>1)
        page.wait_for_function("document.querySelector('video').currentTime > .05")
        for muted in (True,False):
            page.click('#mute')
            page.wait_for_function('value => document.querySelector("video").muted===value',arg=muted)
            assert not video.evaluate("v=>v.paused")
        video.evaluate('v => v.pause()')
        position=video.evaluate("v => v.currentTime")
        for sel in ['#master', '#compact', '#still']:
            name = slug(key) + ('.jpg' if sel == '#still' else '.mp4')
            assert page.locator(sel).evaluate("el => el.href").endswith(name)
        page.select_option('#quality','compact/')
        loaded(page,720 if film['portrait'] else 1280,duration(key))
        assert abs(video.evaluate("v => v.currentTime")-position)<.1
        assert page.locator('#compact').evaluate('el=>el.href')==video.evaluate('v=>v.src')
        page.select_option('#quality','')
        loaded(page,w,duration(key))
        if '../v3/' in film['duration']:
            video.evaluate('v => {v.currentTime=7.5}')
            page.wait_for_function('!document.querySelector("video").seeking')
            for option in ('../v3/', ''):
                page.select_option('#version',option)
                loaded(page,w,duration(key))
                page.wait_for_function('!document.querySelector("video").seeking')
                assert abs(video.evaluate("v=>v.currentTime")-7.5)<.1
                assert page.locator('nav').is_visible()==(key=='all')
                expected=OUT/option/('ads' if film['ad'] else '')/(slug(key)+'.mp4')
                assert expected.resolve().as_uri()==video.evaluate('v=>v.src')
        if not film['ad']:
            for folder in [f for f in cuts if f and f!='../v3/']+['']:
                page.select_option('#version',folder)
                loaded(page,1920,film['duration'][folder])
                assert page.locator('nav').is_visible()==(key=='all' and not folder)
                assert (OUT/folder/(slug(key)+'.mp4')).resolve().as_uri()==video.evaluate("v => v.src")
                assert page.locator('#master').evaluate('el=>el.href')==video.evaluate('v=>v.src')
                assert video.evaluate("v=>v.currentTime")<.1
        print(key,'playback, links, versions, mute and quality passed',flush=True)
    for w in [1440, 900, 390]:
        page.set_viewport_size({'width': w, 'height': 880})
        assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    assert not errors, errors
    page.wait_for_function('Array.from(document.images).every(i=>i.naturalWidth===(i.className==="tall" ? 720 : 1280))')
    browser.close()
    print('Local playback checks passed')
