/*
 * Single source of truth for the "What's new" section in the About tab.
 *
 * Public-facing copy. No internal QA / Playwright / test-fixture language;
 * the popup renders this verbatim to end users. The "How to verify" lines
 * are written as something a user can actually try on the web today.
 *
 * Add a new object at the top of RELEASE_NOTES for every shipped version.
 * Newest first; popup.ts renders the first entry expanded by default.
 *
 * Only the newest entry is translated: its words are getters over the i18n
 * dictionary, so they follow the reader's language. Older entries stay in
 * English, and the popup says so in one translated line above them. When a
 * new version ships, move its words into en.ts the same way and turn the
 * previous entry back into plain English strings.
 */
import { t } from './i18n'

export interface ReleaseFix {
  title: string
  /**
   * Plain-English action a user can take to see the feature in action.
   * Optional `verifyFragment` deep-links to a demo image fixture by name.
   */
  howToVerify: string
  verifyFragment?: string
}

export interface ReleaseEntry {
  tag: string
  date: string
  summary: string
  fixes: ReleaseFix[]
}

export const DEMO_URL = 'https://www.verifieddit.com/demo'

/**
 * How many entries at the top read from the dictionary. The popup puts its
 * "older notes are in English" line before the first one that does not. Raise
 * this with every new entry, which is always translated.
 */
export const TRANSLATED_RELEASES = 7

export const RELEASE_NOTES: readonly ReleaseEntry[] = [
  {
    tag: 'v1.7.2',
    date: '2026-12-09',
    get summary () { return t('release.v172.summary') },
    fixes: [
      {
        get title () { return t('release.v172.fix1.title') },
        get howToVerify () { return t('release.v172.fix1.verify') }
      }
    ]
  },
  {
    tag: 'v1.7.1',
    date: '2026-11-26',
    get summary () { return t('release.v171.summary') },
    fixes: [
      {
        get title () { return t('release.v171.fix1.title') },
        get howToVerify () { return t('release.v171.fix1.verify') }
      },
      {
        get title () { return t('release.v171.fix2.title') },
        get howToVerify () { return t('release.v171.fix2.verify') }
      }
    ]
  },
  {
    tag: 'v1.7.0',
    date: '2026-11-13',
    get summary () { return t('release.v170.summary') },
    fixes: [
      {
        get title () { return t('release.v170.fix1.title') },
        get howToVerify () { return t('release.v170.fix1.verify') }
      },
      {
        get title () { return t('release.v170.fix2.title') },
        get howToVerify () { return t('release.v170.fix2.verify') }
      },
      {
        get title () { return t('release.v170.fix3.title') },
        get howToVerify () { return t('release.v170.fix3.verify') }
      },
      {
        get title () { return t('release.v170.fix4.title') },
        get howToVerify () { return t('release.v170.fix4.verify') }
      },
      {
        get title () { return t('release.v170.fix5.title') },
        get howToVerify () { return t('release.v170.fix5.verify') }
      }
    ]
  },
  {
    tag: 'v1.6.2',
    date: '2026-11-12',
    get summary () { return t('release.v162.summary') },
    fixes: [
      {
        get title () { return t('release.v162.fix1.title') },
        get howToVerify () { return t('release.v162.fix1.verify') }
      },
      {
        get title () { return t('release.v162.fix2.title') },
        get howToVerify () { return t('release.v162.fix2.verify') }
      },
      {
        get title () { return t('release.v162.fix3.title') },
        get howToVerify () { return t('release.v162.fix3.verify') }
      }
    ]
  },
  {
    tag: 'v1.6.1',
    date: '2026-11-11',
    get summary () { return t('release.v161.summary') },
    fixes: [
      {
        get title () { return t('release.v161.fix1.title') },
        get howToVerify () { return t('release.v161.fix1.verify') }
      },
      {
        get title () { return t('release.v161.fix2.title') },
        get howToVerify () { return t('release.v161.fix2.verify') }
      }
    ]
  },
  {
    tag: 'v1.6.0',
    date: '2026-11-10',
    get summary () { return t('release.v160.summary') },
    fixes: [
      {
        get title () { return t('release.v160.fix1.title') },
        get howToVerify () { return t('release.v160.fix1.verify') }
      },
      {
        get title () { return t('release.v160.fix2.title') },
        get howToVerify () { return t('release.v160.fix2.verify') }
      },
      {
        get title () { return t('release.v160.fix3.title') },
        get howToVerify () { return t('release.v160.fix3.verify') }
      },
      {
        get title () { return t('release.v160.fix4.title') },
        get howToVerify () { return t('release.v160.fix4.verify') }
      }
    ]
  },
  {
    tag: 'v1.5.0',
    date: '2026-10-28',
    get summary () { return t('release.v150.summary') },
    fixes: [
      {
        get title () { return t('release.v150.fix1.title') },
        get howToVerify () { return t('release.v150.fix1.verify') }
      },
      {
        get title () { return t('release.v150.fix2.title') },
        get howToVerify () { return t('release.v150.fix2.verify') }
      }
    ]
  },
  {
    tag: 'v1.4.3',
    date: '2026-10-07',
    summary: 'Auto-scan now badges pictures that take a moment to load, and the recovered panel calls a video a video.',
    fixes: [
      {
        title: 'Auto-scan no longer misses pictures that were still loading',
        howToVerify:
          'Turn on auto-scan and open a page of signed pictures on an ordinary connection. Every signed picture gets its badge once it has loaded. Before, a picture that was still loading when it came into view was never checked.'
      },
      {
        title: 'A recovered video is described as a video',
        howToVerify:
          'Recover the label of a stripped video. The panel says the credentials come from a registered video, and the watermark tile no longer names the picture watermark.'
      }
    ]
  },
  {
    tag: 'v1.4.2',
    date: '2026-10-06',
    summary: 'Repairs 1.4.1, which was packaged wrongly and did not start.',
    fixes: [
      {
        title: 'The extension starts again',
        howToVerify:
          'Open the extensions page. Verifieddit shows no errors. Right-click a signed picture and choose Verify: the badge appears.'
      }
    ]
  },
  {
    tag: 'v1.4.1',
    date: '2026-10-05',
    summary: 'A removed label that is found again now shows everything it said, clearly marked as recovered, and the online check works in Chrome.',
    fixes: [
      {
        title: 'Large videos are verified without being downloaded into memory',
        howToVerify:
          'Verify a signed video of a gigabyte or more. Its credential is read at once from its own part of the file. Right-click it and choose Verify to have the whole file checked against the credential as it streams. Until that is done, the panel says "Contents not checked" and the badge is amber, never green.'
      },
      {
        title: 'A video whose label was removed can be found again, without leaving your browser',
        howToVerify:
          'Turn on "Check durable credentials online", right-click a video that has no credentials and choose Verify. One frame is fingerprinted in your browser and only that fingerprint is sent. If a signed video matches, its credential opens marked as recovered. The video itself is never sent.'
      },
      {
        title: 'When several registered records match a recovered picture, all of them are listed',
        howToVerify:
          'Recover the label of a picture that was signed more than once. The panel names the record it shows and lists the others with their dates.'
      },
      {
        title: 'The provenance diagram no longer draws labels on top of each other',
        howToVerify:
          'Open the diagram for a picture made from two signed sources. The finished picture sits between its sources and every line label can be read.'
      },
      {
        title: 'Icon-only badges for anyone who cannot tell the colours apart',
        howToVerify:
          'Open the popup, go to Options and turn on "Icon-only badges, no colour needed". Every badge on the page and in the popup turns black on white and shows a shape: a check for verified, a four-point spark for made with AI, a triangle for an unknown signer, a cross for changed after signing. Turn it off and the colours return.'
      },
      {
        title: 'Recovered credentials are shown in full, marked as recovered from a registry',
        howToVerify:
          'Turn on "Check durable credentials online", right-click an image whose credentials were removed and choose Verify. If a registered copy matches, click the badge: the panel shows the signer, date and history just as it would for a file that still carried them, under a banner saying they were recovered from a registry and describe the original, not this copy.'
      },
      {
        title: 'A recovered AI-made image shows the AI colour, not green',
        howToVerify:
          'Recover the label of an image that was made with AI. Its badge is purple with a recovery arrow. If the details could not be read, the badge is blue.'
      },
      {
        title: 'The online check now runs in Chrome when it is switched on',
        howToVerify:
          'In Chrome, switch the online check on and verify a signed image that declares a durable credential. "Cloud-recoverable" now confirms. Before, Chrome always behaved as if the switch were off.'
      }
    ]
  },
  {
    tag: 'v1.4.0',
    date: '2026-10-05',
    summary: 'New badges that say more at a glance, a plain-language guide to them, and a way to find the label of an image whose credentials were removed.',
    fixes: [
      {
        title: 'New badges: colour is the verdict, a lock means the label is backed up',
        howToVerify:
          'Look at the badge on a signed image. Green is checked and trusted, purple is made with AI and honestly labelled, yellow is signed by someone we do not know, red is changed after signing. A lock in the upper right means a public copy of the label exists. An image with no label shows a white badge with a red slash.'
      },
      {
        title: 'What do the badges mean? One click, in plain words',
        howToVerify:
          'Open the extension. Under the results, click "What do the badges mean?" to see every badge beside a short explanation. Hovering over a badge on a page shows the same explanation.'
      },
      {
        title: 'Find the label of an image whose credentials were removed',
        howToVerify:
          'Turn on "Check durable credentials online" in Options, then right-click an image and choose Verify. If its credentials were stripped but a public copy matches the picture, the badge shows a recovery arrow and tells you who signed the original and when. This is a strong hint, not proof.'
      },
      {
        title: 'More registries are asked, and the registry record is compared with the file',
        howToVerify:
          'With the online check on, inspect a signed image and open "Cloud-recoverable". It names the registry that holds the label and says whether this file is the registered original or differs from it.'
      }
    ]
  },
  {
    tag: 'v1.3.0',
    date: '2026-10-05',
    summary: 'Media signed with the newer timestamp format verifies correctly, and you can choose to share anonymous usage statistics.',
    fixes: [
      {
        title: 'Newer timestamps are read, so a valid file no longer shows an expired-certificate error',
        howToVerify:
          'Verify a file whose signer uses the current timestamp format, such as media from a recent signing service. Earlier versions looked for the timestamp only in the older place, found none, saw that the signing certificate had since expired, and showed an error. The timestamp is now read from both places, and a file signed while its certificate was valid shows as verified.'
      },
      {
        title: 'Anonymous usage statistics, off unless you turn them on',
        howToVerify:
          'Open the extension and look for "Share anonymous usage statistics". It is off by default and nothing is sent until you switch it on. If you do, each event is signed by a key created in your browser and sent to a relay SanMarcSoft operates in the EU, never to a third-party analytics service. No page addresses, media or personal identifiers are included, and your IP address is not stored. Switching it off sends one request to erase your statistics and deletes the key.'
      }
    ]
  },
  {
    tag: 'v1.2.6',
    date: '2026-09-08',
    summary: 'An expired certificate no longer looks like a broken file, and the third durable pillar can be verified again.',
    fixes: [
      {
        title: 'An expired certificate is not evidence the picture changed',
        howToVerify:
          'Verify a photograph whose signing certificate has since expired, such as a press photo from a news site. If a trusted timestamp authority recorded the signing time and that time falls before the certificate expired, the badge no longer says the file failed its integrity check. Both conditions have to hold: an untrusted authority\'s clock is only a claim, and a timestamp taken after expiry proves the opposite of what is needed.'
      },
      {
        title: 'Castlabs-signed media is recognised',
        howToVerify:
          'The bundled trust lists were a month out of date. They now match the official c2pa.org lists, which added the Castlabs C2PA ECC P-384 Root CA. A Castlabs-signed file that previously read as valid but from an unrecognised signer now shows as trusted. No other file\'s verdict changed.'
      },
      {
        title: 'Durable Content Credentials no longer stop at 2 of 3',
        howToVerify:
          'Turn on "Check durable credentials online" in Options, then verify a durably signed image such as the ones on sanmarcsoft.com/blog. The Durable Content Credentials line now reads 3 of 3 verified rather than 2 of 3. The third pillar asks our public manifest store whether the picture\'s fingerprint is on record, and the fingerprint this extension computed disagreed with the one the signing service recorded, so the answer was always no. Both sides now compute it the same way. The check stays off until you switch it on, and with it off 2 of 3 is still the correct reading.'
      }
    ]
  },
  {
    tag: 'v1.2.5',
    date: '2026-09-04',
    summary: 'Preferences opens a real settings page instead of an empty one.',
    fixes: [
      {
        title: 'Settings you can actually reach',
        howToVerify:
          'In Firefox, open the Add-ons Manager, find Verifieddit and click Preferences. You get both settings, automatic scanning and the online durable-credential check, each with a note on what it does. In Chrome the same settings live in the toolbar popup under Options, and the empty Options entry that used to sit in the extensions menu is gone.'
      }
    ]
  },
  {
    tag: 'v1.2.4',
    date: '2026-09-03',
    summary: 'Auto-scan leaves unsigned images alone. A badge now means something was found.',
    fixes: [
      {
        title: 'No more slashed cameras on every image',
        howToVerify:
          'Turn on auto-scan and open any ordinary news page. Images that carry no Content Credentials get no badge at all, instead of the grey camera with a red slash. Right-click an unsigned image and choose Verify with Verifieddit and you still get the "no credentials found" badge, because you asked.',
        verifyFragment: '06-no-c2pa-plain-jpeg'
      }
    ]
  },
  {
    tag: 'v1.2.3',
    date: '2026-09-01',
    summary: 'Badges survive scrolling, and an expired signing certificate is never presented as plainly trusted.',
    fixes: [
      {
        title: 'Badges come back when you scroll back',
        howToVerify:
          'On a long page with auto-scan enabled, scroll away from a checked image and return to it. Its badge is recreated, including for images that carried no credentials at all. Previously any image whose result was "no credentials found" or "verification failed" lost its badge permanently the first time it left the screen.'
      },
      {
        title: 'An expired signing certificate is called out in the panel',
        howToVerify:
          'Open the panel on a file whose signing certificate has expired without a trusted timestamp. The trust line now reads "cert expired, no trusted timestamp" instead of an unqualified checkmark, and the spoken summary for screen readers says the same.'
      }
    ]
  },
  {
    tag: 'v1.2.2',
    date: '2026-09-01',
    summary: 'Content signed by real-world tools (Photoshop, Firefly, Lightroom, Truepic) is now recognised as trusted.',
    fixes: [
      {
        title: 'Adobe- and Truepic-signed content shows a trusted signer',
        howToVerify:
          'Open an image exported from a current Photoshop, Lightroom or Firefly with Content Credentials attached, or any of the example images at contentcredentials.org/verify. The signer panel now reports it as trusted. Previously every one of these rendered as "valid but the signer is not on any trust list", because the extension bundled only the C2PA conformance anchors and not the known-certificate list that real production signers chain to.'
      },
      {
        title: 'Trust anchors added in updates now reach existing installs',
        howToVerify:
          'If you installed before v1.2.0, media signed via trusteddit.com previously stayed untrusted until you reinstalled from scratch. Updating the extension is now enough: newly bundled anchors are merged into your profile on every update.'
      },
      {
        title: 'One damaged trust record no longer disables trust checking',
        howToVerify:
          'Nothing to do: this is a resilience fix. If a stored trust list ever became unreadable, the extension used to stop loading all trust anchors and silently kept stale ones. It now skips the damaged record and carries on.'
      }
    ]
  },
  {
    tag: 'v1.2.1',
    date: '2026-08-11',
    summary: 'The panel opens for everyone, and the provenance graph can be arranged by hand.',
    fixes: [
      {
        title: 'The panel\'s sections open again with "reduce motion" turned on',
        howToVerify:
          'Open the panel on any signed file, click "View more", then click any section heading. Edits and Activity, Signature and Certificates each open and stay open. If your system is set to reduce motion, these headings previously looked like dead controls: the section did open, but the panel stayed clipped to its old height so nothing appeared.'
      },
      {
        title: 'Drag a node in the provenance graph to move it',
        howToVerify:
          'Open the panel on a signed file and expand "Provenance chain". Press a node and drag: it follows the cursor and its arrows come with it, so you can pull apart overlapping nodes and read what was hidden behind them. A "Reset layout" button appears once you have moved anything, and puts everything back.',
        verifyFragment: '07-edge-realworld-cbc-signed'
      },
      {
        title: '"Fit" fills the screen in full-screen view',
        howToVerify:
          'In the provenance graph, click "Full screen", then "Fit". The chain now scales up to fill the display instead of sitting small in the middle of an empty canvas.'
      },
      {
        title: 'The panel works on pages that were already open',
        howToVerify:
          'Reload or update the extension with tabs already open, then verify an image on one of them. The panel appears. It could previously have nowhere to draw on a page that finished loading before the extension attached.'
      }
    ]
  },
  {
    tag: 'v1.2.0',
    date: '2026-08-11',
    summary: 'The popup lists everything it looked at, not only what turned out to be signed.',
    fixes: [
      {
        title: 'Every file the extension analysed is listed',
        howToVerify:
          'Open the Verifieddit toolbar icon on any ordinary page, a news article or a shop. You now get one row per image, video and audio file, whatever the outcome. The popup used to show only files that turned out to be signed, so on most pages it sat on "Scanning..." forever with nothing to report.'
      },
      {
        title: 'Files with no Content Credentials say so, quietly',
        howToVerify:
          'Look for the "No Creds" badge. Those rows are dimmed, and come to full strength when you hover or tab to them. Absence of a signature is a real finding, but a weaker one than any verdict about a signature that exists.'
      },
      {
        title: '"No credentials" and "could not check" are no longer the same answer',
        howToVerify:
          'A file the extension could not read now reads "Unchecked" rather than being reported as unsigned. Telling you a signed file carries no credentials is the worst mistake a verifier can make, so the two are kept apart.'
      },
      {
        title: 'Right-click, "Verify with Verifieddit" works again',
        howToVerify:
          'Right-click any image on any site and choose "Verify with Verifieddit". A badge appears on the image with the verdict. It now works on wrapped figures, responsive images, and the transparent click-catching layers most news sites put over their photographs, and it tells you when a check fails instead of doing nothing at all.'
      }
    ]
  },
  {
    tag: 'v1.1.1',
    date: '2026-08-03',
    summary: 'The one thing that phoned home now asks first, and the AI label says only what it can prove.',
    fixes: [
      {
        title: 'Nothing is sent unless you ask for it',
        howToVerify:
          'Open the panel on any signed file and click "Cloud-recoverable" under Durable Content Credentials. It explains that confirming it means sending a fingerprint of the image to our manifest store, and lets you turn that on. Until you do, the extension makes no request you did not start with a click. You can change your mind in the Options tab.'
      },
      {
        title: 'Every durability check explains itself',
        howToVerify:
          'Click any of the three pillars in the panel. Each says in plain language what it means and whether confirming it involves sending anything.'
      },
      {
        title: 'The AI row says "declared", because that is what it knows',
        howToVerify:
          'Open the popup and look at the row now labelled "AI (declared by signer)". It reports what a signer wrote in their own signed manifest. A file with no such declaration reads "not declared" rather than "no", because nothing here inspects pixels and an absent declaration is not proof of human authorship.'
      }
    ]
  },
  {
    tag: 'v1.1.0',
    date: '2026-08-03',
    summary: 'Interactive provenance graph, a rebuilt popup, and a trust list resynced with the C2PA Conformance Program.',
    fixes: [
      {
        title: 'Interactive provenance graph replaces the flat ingredient list',
        howToVerify:
          'Click any badge to open the panel. The chain of custody is now a graph you can explore: click a node to expand its detail, drag to pan, scroll or use +/- to zoom, Fit to frame the whole chain, Full screen for a closer look, Escape to come back. It shows multi-generation ingredient history, assertion and sensor-telemetry nodes, and the relationship between each step.',
        verifyFragment: '07-edge-realworld-cbc-signed'
      },
      {
        title: 'The graph is in the popup too, and the popup matches the website',
        howToVerify:
          'Click the Verifieddit toolbar icon. The Validation tab now shows the provenance graph for media on the page you are viewing, and the tabs are styled to match verifieddit.com rather than the browser default.'
      },
      {
        title: 'More signers are recognised as trusted',
        howToVerify:
          'Open the Trust Lists tab. The bundled list now carries all 29 anchors from the C2PA Conformance Program, plus the 21 official timestamp authorities. Media signed by Huawei, Huanyu, Verimago, Snowball, Encypher, TrustAsia or RealReel previously showed as valid-but-unknown; it now resolves to a named, trusted signer.'
      },
      {
        title: 'Only genuinely AI-generated media is labelled as AI',
        howToVerify:
          'The AI marker now comes from what a file declares about itself in its Content Credentials, not from which company signed it. Previously anything signed under certain corporate certificate authorities was marked AI-generated, including ordinary photographs, and AI images from other tools were missed.'
      },
      {
        title: 'Test-signing keys are no longer trusted in the published build',
        howToVerify:
          'The demo fixtures shipped with the source are signed by a development key that lives in the public repository. That key is no longer loaded as a trust anchor in the version you install, so nothing signed with it can appear trusted to you.'
      },
      {
        title: 'Fewer permissions, and the right-click item stays put',
        howToVerify:
          'The bookmarks permission and the feature behind it are gone entirely. "Verify with Verifieddit" in your right-click menu also no longer disappears after the browser suspends the extension in the background.'
      }
    ]
  },
  {
    tag: 'v1.0.0',
    date: '2026-05-17',
    summary: 'Initial public release. Verify C2PA Content Credentials on any webpage.',
    fixes: [
      {
        title: 'Automatic detection of signed media on every page',
        howToVerify:
          'Open any page with C2PA-credentialed images (try the demo page link above). Verifieddit overlays a small badge in the corner of each verified piece of media — green for trusted, yellow for an unknown signer, red for an integrity failure.'
      },
      {
        title: 'Click a badge for the full provenance panel',
        howToVerify:
          'Click any badge to open the provenance panel: who created the content, what tools touched it, the certificate trust chain, the trusted timestamp, and the ingredient history.'
      },
      {
        title: 'Right-click to inspect any image, video, or audio',
        howToVerify:
          'Right-click any media element on any page and choose "Verify with Verifieddit." A new tab opens with the full Content Credentials inspection — works whether auto-scan is on or off.'
      },
      {
        title: '100% local processing, zero servers',
        howToVerify:
          'Every byte of verification work happens inside your browser using locally-bundled WebAssembly. No media is uploaded anywhere. No analytics, no telemetry, no account required. See the Privacy Policy linked from the listing.'
      }
    ]
  }
]
