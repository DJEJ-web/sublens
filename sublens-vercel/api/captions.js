// api/captions.js
// Vercel serverless function — runs on the server, so no CORS restrictions.
// Fetches YouTube caption track list and caption XML on behalf of the browser.

export default async function handler(req, res) {
  // Allow browser to call this endpoint
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const { action, videoId, lang, name, baseUrl } = req.query;

  if (!videoId && !baseUrl) {
    return res.status(400).json({ error: 'Missing videoId or baseUrl' });
  }

  try {
    if (action === 'tracks') {
      // ── Strategy A: scrape captionTracks from YouTube page ──────────
      const pageRes = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept-Language': 'en-US,en;q=0.9',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        }
      });

      if (!pageRes.ok) throw new Error('YouTube page returned HTTP ' + pageRes.status);
      const html = await pageRes.text();

      // Extract captionTracks JSON array from the page
      const re = /"captionTracks"\s*:\s*(\[.*?\])\s*,\s*"(?:audioTracks|translationLanguages|defaultAudioTrackIndex|isTranslatable)"/s;
      const m = html.match(re);

      if (m) {
        try {
          const tracks = JSON.parse(m[1]);
          return res.status(200).json({ tracks: tracks.map(t => ({
            lang:    t.languageCode || '',
            name:    t.name?.simpleText || t.name?.runs?.[0]?.text || '',
            kind:    t.kind || '',
            baseUrl: t.baseUrl || '',
            label:   (t.name?.simpleText || t.languageCode || '?') + (t.kind === 'asr' ? ' (auto-generated)' : ''),
          }))});
        } catch {}
      }

      // ── Strategy B: timedtext list API ─────────────────────────────
      const listRes = await fetch(`https://video.google.com/timedtext?type=list&v=${videoId}`, {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });
      const xml = await listRes.text();

      // Parse XML manually (no DOM on server)
      const trackMatches = [...xml.matchAll(/<track[^>]*>/g)];
      if (trackMatches.length) {
        const tracks = trackMatches.map(m => {
          const attr = (name) => { const r = m[0].match(new RegExp(`${name}="([^"]*)"`, 'i')); return r ? r[1] : ''; };
          const lang = attr('lang_code');
          const name_ = attr('name');
          const kind = attr('kind');
          const label = (attr('lang_translated') || lang) + (kind === 'asr' ? ' (auto)' : '');
          const bUrl = `https://video.google.com/timedtext?v=${videoId}&lang=${lang}&fmt=srv3` + (name_ ? `&name=${encodeURIComponent(name_)}` : '');
          return { lang, name: name_, kind, baseUrl: bUrl, label };
        });
        return res.status(200).json({ tracks });
      }

      // No tracks found
      return res.status(200).json({ tracks: [] });

    } else if (action === 'xml') {
      // ── Fetch the actual caption XML ────────────────────────────────
      let url = baseUrl
        ? decodeURIComponent(baseUrl)
        : `https://video.google.com/timedtext?v=${videoId}&lang=${lang || 'en'}&fmt=srv3${name ? `&name=${encodeURIComponent(name)}` : ''}`;

      // Make sure fmt=srv3 is set
      if (!url.includes('fmt=')) url += '&fmt=srv3';

      const xmlRes = await fetch(url, {
        headers: { 'User-Agent': 'Mozilla/5.0' }
      });

      if (!xmlRes.ok) throw new Error('Caption fetch returned HTTP ' + xmlRes.status);
      const xml = await xmlRes.text();

      if (!xml || xml.trim() === '') {
        return res.status(404).json({ error: 'No caption data returned — video may not have captions.' });
      }

      // Return raw XML to the browser
      res.setHeader('Content-Type', 'application/xml');
      return res.status(200).send(xml);

    } else {
      return res.status(400).json({ error: 'Unknown action. Use action=tracks or action=xml' });
    }

  } catch (e) {
    console.error('[captions api]', e);
    return res.status(500).json({ error: e.message });
  }
}
