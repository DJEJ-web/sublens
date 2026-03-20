// api/captions.js — Vercel serverless function
// Fetches YouTube caption tracks and XML server-side (no CORS restrictions).

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Cache-Control', 's-maxage=300'); // cache 5 min on Vercel edge
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action, videoId, lang, name, baseUrl } = req.query;
  if (!videoId && !baseUrl) return res.status(400).json({ error: 'Missing videoId or baseUrl' });

  // Sanitise videoId — must be 11 alphanumeric chars
  if (videoId && !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return res.status(400).json({ error: 'Invalid videoId format' });
  }

  const YT_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };

  try {

    // ════════════════════════════════════════════════
    // ACTION: tracks — discover available caption tracks
    // ════════════════════════════════════════════════
    if (action === 'tracks') {

      // Strategy A: scrape ytInitialPlayerResponse from the YouTube page
      // This is the most complete source — includes asr (auto-generated) tracks
      // and gives us direct baseUrls we can fetch without further discovery.
      try {
        const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
          headers: YT_HEADERS,
        });

        if (pageRes.ok) {
          const html = await pageRes.text();

          // Multiple patterns in case YouTube's structure changes
          const patterns = [
            /"captionTracks"\s*:\s*(\[.*?\])\s*,\s*"(?:audioTracks|translationLanguages|defaultAudioTrackIndex|isTranslatable)"/s,
            /"captionTracks"\s*:\s*(\[[\s\S]{10,10000}?\])\s*,\s*"/,
          ];

          for (const re of patterns) {
            const m = html.match(re);
            if (!m) continue;
            try {
              const raw = JSON.parse(m[1]);
              if (!Array.isArray(raw) || !raw.length) continue;

              const tracks = raw.map(t => ({
                lang:    t.languageCode || '',
                name:    t.name?.simpleText || t.name?.runs?.[0]?.text || '',
                kind:    t.kind || '',
                baseUrl: t.baseUrl || '',
                label:   (t.name?.simpleText || t.languageCode || '?') +
                         (t.kind === 'asr' ? ' (auto-generated)' : ''),
              }));

              console.log('[captions] page scrape found', tracks.length, 'tracks');
              return res.status(200).json({ tracks });
            } catch (parseErr) {
              console.warn('[captions] JSON parse failed on pattern match:', parseErr.message);
            }
          }
          console.warn('[captions] page scraped but no captionTracks found in HTML');
        }
      } catch (e) {
        console.warn('[captions] page scrape error:', e.message);
      }

      // Strategy B: timedtext list XML (older API, still works for many videos)
      try {
        const listRes = await fetch(
          `https://video.google.com/timedtext?type=list&v=${videoId}`,
          { headers: YT_HEADERS }
        );
        if (listRes.ok) {
          const xml = await listRes.text();
          const trackMatches = [...xml.matchAll(/<track[^>]*>/g)];

          if (trackMatches.length) {
            const tracks = trackMatches.map(m => {
              const attr = n => { const r = m[0].match(new RegExp(`${n}="([^"]*)"`, 'i')); return r ? r[1] : ''; };
              const lg = attr('lang_code');
              const nm = attr('name');
              const kd = attr('kind');
              const bUrl = `https://video.google.com/timedtext?v=${videoId}&lang=${lg}&fmt=srv3` +
                           (nm ? `&name=${encodeURIComponent(nm)}` : '');
              return {
                lang: lg, name: nm, kind: kd, baseUrl: bUrl,
                label: (attr('lang_translated') || lg) + (kd === 'asr' ? ' (auto)' : ''),
              };
            });
            console.log('[captions] timedtext API found', tracks.length, 'tracks');
            return res.status(200).json({ tracks });
          }
        }
      } catch (e) {
        console.warn('[captions] timedtext list error:', e.message);
      }

      // Strategy C: return probe slots — we'll try fetching them directly in action=xml
      // YouTube almost always has auto-generated captions even when not listed
      console.log('[captions] no tracks found via scrape/API, returning probe slots');
      return res.status(200).json({ tracks: [
        { lang: 'en', name: '', kind: 'asr', baseUrl: '', label: 'English (auto-generated)' },
        { lang: 'en', name: 'en', kind: '',  baseUrl: '', label: 'English (manual)' },
      ]});

    // ════════════════════════════════════════════════
    // ACTION: xml — fetch the actual caption XML
    // ════════════════════════════════════════════════
    } else if (action === 'xml') {

      const lg = lang || 'en';
      const nm = name ? `&name=${encodeURIComponent(name)}` : '';

      // Build a list of URLs to try, most specific first
      const urlsToTry = [];

      // 1. Direct baseUrl from page scrape (most reliable)
      if (baseUrl) {
        const decoded = decodeURIComponent(baseUrl);
        // Ensure fmt=srv3 is appended
        urlsToTry.push(decoded.includes('fmt=') ? decoded : decoded + '&fmt=srv3');
        // Also try without fmt in case srv3 isn't supported
        urlsToTry.push(decoded.replace(/[&?]fmt=[^&]*/g, ''));
      }

      // 2. Standard timedtext URLs
      urlsToTry.push(`https://video.google.com/timedtext?v=${videoId}&lang=${lg}&fmt=srv3${nm}`);
      urlsToTry.push(`https://video.google.com/timedtext?v=${videoId}&lang=${lg}${nm}`);
      // 3. Explicitly request auto-generated (asr) track
      urlsToTry.push(`https://video.google.com/timedtext?v=${videoId}&lang=${lg}&kind=asr&fmt=srv3`);
      // 4. Use tlang for translation — sometimes exposes tracks not listed
      urlsToTry.push(`https://video.google.com/timedtext?v=${videoId}&lang=${lg}&tlang=en&fmt=srv3`);
      // 5. No language — let YouTube pick default
      urlsToTry.push(`https://video.google.com/timedtext?v=${videoId}&fmt=srv3`);
      // 6. Deduplicate
      const seen = new Set();
      const dedupedUrls = urlsToTry.filter(u => { if (seen.has(u)) return false; seen.add(u); return true; });

      for (const url of dedupedUrls) {
        try {
          console.log('[captions] trying xml url:', url);
          const xmlRes = await fetch(url, { headers: YT_HEADERS });
          if (!xmlRes.ok) { console.warn('[captions] non-ok status', xmlRes.status, 'for', url); continue; }

          const xml = await xmlRes.text();

          // Reject empty or stub responses
          if (!xml || xml.trim() === '') { console.warn('[captions] empty response'); continue; }
          if (xml.includes('<transcript/>') || xml.includes('<timedtext/>')) { console.warn('[captions] empty transcript stub'); continue; }
          if (!xml.includes('<p ') && !xml.includes('<text ')) { console.warn('[captions] no caption elements found'); continue; }

          console.log('[captions] success, length:', xml.length, 'url:', url);
          res.setHeader('Content-Type', 'application/xml; charset=utf-8');
          return res.status(200).send(xml);
        } catch (e) {
          console.warn('[captions] fetch error for', url, ':', e.message);
        }
      }

      return res.status(404).json({
        error: 'No captions found for this video. It may have captions disabled, be a live stream, be age-restricted, or be a very new upload (captions take a few minutes to generate).'
      });

    } else {
      return res.status(400).json({ error: 'Unknown action. Use action=tracks or action=xml.' });
    }

  } catch (e) {
    console.error('[captions] unhandled error:', e);
    return res.status(500).json({ error: 'Internal server error: ' + e.message });
  }
}
