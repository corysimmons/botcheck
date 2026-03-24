/**
 * BotCheck - Popup Script
 * Renders stats, bot score, and controls.
 */

const $ = (sel) => document.querySelector(sel);
const content = $("#content");
const handleEl = $("#handle");

let refreshTimer = null;

function init() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs[0]) {
      showNotProfile();
      return;
    }

    chrome.tabs.sendMessage(tabs[0].id, { action: "getStats" }, (res) => {
      if (chrome.runtime.lastError || !res) {
        showNotProfile();
        return;
      }

      if (!res.isProfile) {
        showNotProfile();
        return;
      }

      handleEl.textContent = `@${res.handle}`;

      if (!res.isWithReplies) {
        showNeedRepliesTab(res.handle);
        return;
      }

      renderProfile(res);

      refreshTimer = setInterval(() => {
        chrome.tabs.sendMessage(tabs[0].id, { action: "getStats" }, (r) => {
          if (r && r.isWithReplies) renderProfile(r);
        });
      }, 2000);
    });
  });
}

function showNotProfile() {
  content.innerHTML = `
    <div class="not-profile">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M15 11a3 3 0 11-6 0 3 3 0 016 0z"/>
        <path d="M17.5 21h-11a2 2 0 01-2-2v-1c0-2.761 3.582-5 8-5s8 2.239 8 5v1a2 2 0 01-2 2z"/>
      </svg>
      <p>Navigate to a Twitter/X profile<br/>to start analyzing.</p>
    </div>
  `;
}

function showNeedRepliesTab(handle) {
  const url = `https://x.com/${handle}/with_replies`;
  content.innerHTML = `
    <div class="not-profile">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
        <path d="M13 16h-1v-4h-1m1-4h.01M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/>
      </svg>
      <p style="margin-bottom:12px">BotCheck needs the <strong>Replies</strong> tab to scan all activity.</p>
      <a href="#" id="go-replies" class="go-replies-link">Go to Replies tab →</a>
    </div>
  `;
  const link = document.getElementById("go-replies");
  if (link) {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        if (tabs[0]) chrome.tabs.update(tabs[0].id, { url });
      });
      window.close();
    });
  }
}

function getConfidencePct(scanned, profileMeta) {
  if (!scanned) return 0;
  // If we know total posts, blend fast start with steady climb through the middle
  if (profileMeta && profileMeta.postCount && profileMeta.postCount > 0) {
    const ratio = scanned / profileMeta.postCount;
    // Exponential decay, stretched so it hits 100 at ~20% scanned
    return Math.min(100, Math.round((1 - Math.exp(-ratio * 18)) * 112));
  }
  // Fallback: exponential decay on scan count, stretched to hit 100 fast
  return Math.min(100, Math.round((1 - Math.exp(-scanned / 8)) * 112));
}

function formatAge(joinDateMs) {
  if (!joinDateMs) return "Unknown";
  const days = (Date.now() - joinDateMs) / (1000 * 60 * 60 * 24);
  const years = Math.floor(days / 365.25);
  const months = Math.floor((days % 365.25) / 30.44);
  if (years > 0) return months > 0 ? `${years}y ${months}mo` : `${years}y`;
  if (months > 0) return `${months}mo`;
  return `${Math.floor(days)}d`;
}

function formatCount(n) {
  if (n === null || n === undefined) return "\u2014";
  if (n >= 1000000) return (n / 1000000).toFixed(1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(1) + "K";
  return n.toLocaleString();
}

function computeBotScore(stats, profileMeta) {
  const total = stats.totalScanned;
  if (total < 10) return { score: -1, label: "Need more data", class: "", signals: [] };

  let score = 0;
  const signals = [];
  const now = Date.now();
  const pm = profileMeta || {};

  // Signal 1: Retweet ratio (0-40 points)
  const rtRatio = total > 0 ? stats.retweets / total : 0;
  let rtPts = 0;
  if (rtRatio > 0.9) rtPts = 40;
  else if (rtRatio > 0.8) rtPts = 30;
  else if (rtRatio > 0.7) rtPts = 22;
  else if (rtRatio > 0.5) rtPts = 12;
  else if (rtRatio > 0.3) rtPts = 5;
  score += rtPts;
  if (rtPts > 0) signals.push({ text: `Retweet ratio ${(rtRatio * 100).toFixed(0)}%`, pts: rtPts });

  // Signal 2: Posting cadence (0-35 points)
  const allTimestamps = stats.timestamps || [];
  let freqPts = 0;
  if (allTimestamps.length >= 10) {
    const sorted = [...allTimestamps].sort((a, b) => a - b);
    const gaps = [];
    for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i] - sorted[i - 1]);
    gaps.sort((a, b) => a - b);
    const medianGap = gaps[Math.floor(gaps.length / 2)] / 60000;

    if (medianGap < 1) freqPts += 25;
    else if (medianGap < 2) freqPts += 18;
    else if (medianGap < 5) freqPts += 10;
    else if (medianGap < 10) freqPts += 4;

    const hours = new Set();
    for (const ts of allTimestamps) hours.add(new Date(ts).getHours());
    if (hours.size >= 22) freqPts += 10;
    else if (hours.size >= 18) freqPts += 5;
  }
  freqPts = Math.min(35, freqPts);
  score += freqPts;
  if (freqPts > 0) signals.push({ text: "Rapid posting cadence", pts: freqPts });

  // Signal 3: Account age (0-25 points)
  if (pm.joinDate) {
    const ageMonths = (now - pm.joinDate) / (1000 * 60 * 60 * 24 * 30.44);
    let agePts = 0;
    if (ageMonths < 1) agePts = 25;
    else if (ageMonths < 3) agePts = 20;
    else if (ageMonths < 6) agePts = 14;
    else if (ageMonths < 12) agePts = 7;
    score += agePts;
    if (agePts > 0) signals.push({ text: `Account only ${formatAge(pm.joinDate)} old`, pts: agePts });
  }

  // Signal 4: Followers-to-age ratio (0-50 points)
  // Heaviest single signal. Old account + few followers = almost certainly a bot.
  // No penalty under 3 months. Scales smoothly up.
  if (pm.joinDate && pm.followers !== null) {
    const ageMonthsF = (now - pm.joinDate) / (1000 * 60 * 60 * 24 * 30.44);
    let fPts = 0;
    if (ageMonthsF >= 3) {
      // Expected: 30 followers per year
      const ageYears = ageMonthsF / 12;
      const expected = 30 * ageYears;

      // How suspiciously low? pow(0.4) — aggressive curve, even partial miss hits hard
      const rawSuspicion = Math.max(0, 1 - pm.followers / expected);
      const suspicion = Math.pow(rawSuspicion, 0.4);

      // Age weight: ramps from 0 at 3mo, ~0.6 at 9mo, ~0.8 at 1.5yr, 1.0 at 2.5yr+
      const ageWeight = Math.min(1, Math.pow((ageMonthsF - 3) / 27, 0.45));

      // Continuous score: suspicion * age weight * max points
      fPts = Math.round(suspicion * ageWeight * 65);

      if (fPts > 0) {
        signals.push({ text: `${formatCount(pm.followers)} followers in ${formatAge(pm.joinDate)}`, pts: fPts });
      }
    }
    score += fPts;
  }

  // Signal 5: Posts per day vs account age (0-35 points)
  if (pm.joinDate && pm.postCount) {
    const ageDays = (now - pm.joinDate) / (1000 * 60 * 60 * 24);
    const ppd = ageDays > 0 ? pm.postCount / ageDays : 0;
    let pPts = 0;
    if (ppd > 500) pPts = 35;
    else if (ppd > 100) pPts = 25;
    else if (ppd > 50) pPts = 18;
    else if (ppd > 30) pPts = 10;
    score += pPts;
    if (pPts > 0) signals.push({ text: `~${Math.round(ppd)} posts/day`, pts: pPts });
  }

  // Signal 6: Short post ratio (0-25 points)
  if (stats.measuredPosts >= 10) {
    const shortRatio = stats.shortPosts / stats.measuredPosts;
    let sPts = 0;
    if (shortRatio > 0.8) sPts = 25;
    else if (shortRatio > 0.6) sPts = 18;
    else if (shortRatio > 0.4) sPts = 10;
    score += sPts;
    if (sPts > 0) signals.push({ text: `${(shortRatio * 100).toFixed(0)}% of posts are ≤5 words`, pts: sPts });
  }

  // Signal 7: No sleep pattern (0-30 points)
  // Group posts by date. For each day with enough activity, check if there's a 6+ hour gap.
  // If most active days have no sleep gap, it's likely automated.
  if (allTimestamps.length >= 20) {
    const dayMap = {};
    for (const ts of allTimestamps) {
      const d = new Date(ts);
      const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      if (!dayMap[key]) dayMap[key] = [];
      dayMap[key].push(d.getHours());
    }

    let daysWithSleep = 0;
    let activeDays = 0;

    for (const hours of Object.values(dayMap)) {
      // Need posts in at least 4 different hours to meaningfully judge a day
      const uniqueHours = [...new Set(hours)].sort((a, b) => a - b);
      if (uniqueHours.length < 4) continue;
      activeDays++;

      // Check for a 6+ hour consecutive gap (wrapping around midnight)
      let maxGap = 0;
      for (let i = 1; i < uniqueHours.length; i++) {
        maxGap = Math.max(maxGap, uniqueHours[i] - uniqueHours[i - 1]);
      }
      // Wrap-around gap: from last hour to first hour next day
      const wrapGap = 24 - uniqueHours[uniqueHours.length - 1] + uniqueHours[0];
      maxGap = Math.max(maxGap, wrapGap);

      if (maxGap >= 6) daysWithSleep++;
    }

    if (activeDays >= 3) {
      const noSleepRatio = 1 - (daysWithSleep / activeDays);
      const slPts = Math.round(noSleepRatio * 30);
      score += slPts;
      if (slPts > 0) signals.push({ text: `No sleep pattern (${Math.round(noSleepRatio * 100)}% of days)`, pts: slPts });
    }
  }

  // Signal 8: No original posts (0-20 points)
  // Based on scanned posts only. Under 2% originals = max penalty, scales linearly.
  if (total >= 15) {
    const originals = stats.originals || 0;
    const originalRatio = originals / total;
    if (originalRatio < 0.02) {
      const oPts = Math.round((1 - originalRatio / 0.02) * 20);
      score += oPts;
      if (oPts > 0) signals.push({ text: `Only ${(originalRatio * 100).toFixed(1)}% original posts`, pts: oPts });
    }
  }

  score = Math.min(100, Math.max(0, score));

  let label, cls;
  if (score >= 65) { label = "Likely Bot"; cls = "likely-bot"; }
  else if (score >= 35) { label = "Suspicious"; cls = "suspicious"; }
  else { label = "Likely Human"; cls = "human"; }

  return { score, label, class: cls, signals };
}

function getHourDistribution(timestamps) {
  const hours = new Array(24).fill(0);
  for (const ts of timestamps) {
    hours[new Date(ts).getHours()]++;
  }
  return hours;
}

function getTimingNote(timestamps) {
  if (timestamps.length < 20) return null;

  const hours = getHourDistribution(timestamps);
  const max = Math.max(...hours);
  if (max === 0) return null;

  const nightActivity = hours.slice(0, 6).reduce((a, b) => a + b, 0);
  const totalActivity = timestamps.length;
  const nightPct = nightActivity / totalActivity;
  const activeHours = hours.filter((h) => h > 0).length;

  if (activeHours >= 22) {
    return { text: "Posts across nearly all 24 hours — no clear sleep pattern.", suspicious: true };
  }

  if (nightPct > 0.3) {
    return { text: `${Math.round(nightPct * 100)}% of activity between midnight–6AM.`, suspicious: true };
  }

  const sorted = [...timestamps].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    gaps.push(sorted[i] - sorted[i - 1]);
  }
  if (gaps.length > 10) {
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const variance = gaps.reduce((a, b) => a + (b - mean) ** 2, 0) / gaps.length;
    const cv = Math.sqrt(variance) / mean;
    if (cv < 0.3) {
      return { text: "Unusually regular posting intervals — machine-like cadence.", suspicious: true };
    }
  }

  return { text: "Normal posting pattern detected.", suspicious: false };
}

function renderProfile(res) {
  const stats = res.stats;
  const profileMeta = res.profileMeta || {};
  const total = stats.totalScanned;
  const bot = computeBotScore(stats, profileMeta);

  const pct = (n) => (total > 0 ? ((n / total) * 100).toFixed(1) : "0.0");

  // Score ring
  const circumference = 2 * Math.PI * 42;
  const scoreOffset = bot.score >= 0
    ? circumference - (bot.score / 100) * circumference
    : circumference;

  const scoreColor = bot.score >= 65 ? "var(--red)"
    : bot.score >= 35 ? "var(--amber)"
    : "var(--accent)";

  // Hour chart uses ALL timestamps (including replies)
  const allTimestamps = stats.timestamps || [];
  let hourChart = "";
  if (allTimestamps.length >= 10) {
    const hours = getHourDistribution(allTimestamps);
    const maxH = Math.max(...hours, 1);
    const bars = hours
      .map((h, i) =>
        `<div class="hour-bar" style="height:${Math.max((h / maxH) * 100, 4)}%;${h === 0 ? "opacity:0.15;" : ""}" title="${i}:00 — ${h} posts"></div>`
      ).join("");

    const note = getTimingNote(allTimestamps);
    const noteHtml = note
      ? `<div class="timing-note ${note.suspicious ? "" : "clean"}">${note.text}</div>`
      : "";

    hourChart = `
      <div class="timing-section">
        <h3>All Activity by Hour (24h)</h3>
        <div class="hour-grid">${bars}</div>
        <div class="hour-labels">
          <span>12a</span><span>6a</span><span>12p</span><span>6p</span><span>12a</span>
        </div>
        ${noteHtml}
      </div>
    `;
  }

  // Breakdown bars
  const breakdown = [
    { label: "Original", count: stats.originals, color: "var(--accent)" },
    { label: "Replies", count: stats.replies || 0, color: "var(--blue)" },
    { label: "Retweets", count: stats.retweets, color: "var(--red)" },
    { label: "Quotes", count: stats.quotetweets, color: "var(--amber)" },
  ];

  const breakdownHtml = breakdown
    .map((b) => `
    <div class="breakdown-row">
      <span class="breakdown-label">${b.label}</span>
      <div class="breakdown-bar-wrap">
        <div class="breakdown-bar" style="width:${total > 0 ? (b.count / total) * 100 : 0}%;background:${b.color}"></div>
      </div>
      <span class="breakdown-pct">${pct(b.count)}%</span>
    </div>
  `).join("");

  content.innerHTML = `
    <div class="score-section">
      <div class="score-ring">
        <svg viewBox="0 0 100 100">
          <circle class="bg-ring" cx="50" cy="50" r="42" />
          <circle class="fg-ring" cx="50" cy="50" r="42"
            stroke="${scoreColor}"
            stroke-dasharray="${circumference}"
            stroke-dashoffset="${scoreOffset}" />
        </svg>
        <div class="score-value" style="color:${scoreColor}">
          ${bot.score >= 0 ? bot.score : "—"}
          <small>Bot Score</small>
        </div>
      </div>
      ${bot.label ? `<span class="verdict ${bot.class}">${bot.label}</span>` : ""}
    </div>

    <div class="controls">
      ${res.scanning
        ? '<button class="danger" id="btn-stop">Stop</button>'
        : '<button class="primary" id="btn-scan">Scan</button>'
      }
      <button id="btn-reset">Reset</button>
    </div>

    <div class="scan-count">
      <strong>${total.toLocaleString()}</strong> posts scanned
    </div>

    ${res.scanning ? '<div class="scanning-indicator"><div class="dot"></div>Scanning…</div>' : ""}

    <div class="confidence-bar-section">
      <div class="confidence-label">
        <span>Confidence</span>
        <span class="confidence-pct">${getConfidencePct(total, profileMeta)}%</span>
      </div>
      <div class="confidence-track">
        <div class="confidence-fill" style="width:${getConfidencePct(total, profileMeta)}%"></div>
      </div>
    </div>

    ${bot.signals.length > 0 ? `
    <div class="signals">
      ${bot.signals.map(s => `<div class="signal-item"><span>${s.text}</span><span class="signal-pts">+${s.pts}</span></div>`).join("")}
    </div>` : ""}

    ${profileMeta.joinDate || profileMeta.followers !== null || profileMeta.postCount ? `
    <div class="account-info">
      ${profileMeta.joinDate ? `<div class="account-info-cell"><div class="label">Account Age</div><div class="value">${formatAge(profileMeta.joinDate)}</div></div>` : ""}
      ${profileMeta.followers !== null ? `<div class="account-info-cell"><div class="label">Followers</div><div class="value">${formatCount(profileMeta.followers)}</div></div>` : ""}
    </div>
    ${profileMeta.postCount ? `
    <div class="account-info account-info-full">
      <div class="account-info-cell"><div class="label">Total Posts</div><div class="value">${formatCount(profileMeta.postCount)}${profileMeta.joinDate ? `<span class="posts-per-day">~${Math.round(profileMeta.postCount / ((Date.now() - profileMeta.joinDate) / 86400000))}/day</span>` : ""}</div></div>
    </div>` : ""}` : ""}

    <div class="breakdown">
      ${breakdownHtml}
    </div>

    <div class="stats-grid">
      <div class="stat-cell">
        <div class="label">Originals</div>
        <div class="value">${stats.originals}<span class="pct">${pct(stats.originals)}%</span></div>
      </div>
      <div class="stat-cell">
        <div class="label">Replies</div>
        <div class="value">${stats.replies || 0}<span class="pct">${pct(stats.replies || 0)}%</span></div>
      </div>
      <div class="stat-cell">
        <div class="label">Retweets</div>
        <div class="value">${stats.retweets}<span class="pct">${pct(stats.retweets)}%</span></div>
      </div>
      <div class="stat-cell">
        <div class="label">Quotes</div>
        <div class="value">${stats.quotetweets}<span class="pct">${pct(stats.quotetweets)}%</span></div>
      </div>
      <div class="stat-cell">
        <div class="label">Cadence</div>
        <div class="value" style="font-size:12px">${getCadenceLabel(allTimestamps)}</div>
      </div>
    </div>

    ${hourChart}
  `;

  const btnScan = $("#btn-scan");
  const btnStop = $("#btn-stop");
  const btnReset = $("#btn-reset");

  if (btnScan) {
    btnScan.addEventListener("click", () => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        chrome.tabs.sendMessage(tabs[0].id, { action: "startScan" });
      });
    });
  }

  if (btnStop) {
    btnStop.addEventListener("click", () => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        chrome.tabs.sendMessage(tabs[0].id, { action: "stopScan" });
      });
    });
  }

  if (btnReset) {
    btnReset.addEventListener("click", () => {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        chrome.tabs.sendMessage(tabs[0].id, { action: "reset" }, () => {
          init();
        });
      });
    });
  }
}

function getCadenceLabel(timestamps) {
  if (timestamps.length < 5) return "—";
  const sorted = [...timestamps].sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    gaps.push(sorted[i] - sorted[i - 1]);
  }
  gaps.sort((a, b) => a - b);
  const medianMs = gaps[Math.floor(gaps.length / 2)];
  const mins = medianMs / 60000;

  if (mins < 1) return "<1m avg";
  if (mins < 60) return `${Math.round(mins)}m avg`;
  const hrs = mins / 60;
  if (hrs < 24) return `${hrs.toFixed(1)}h avg`;
  return `${(hrs / 24).toFixed(1)}d avg`;
}

window.addEventListener("unload", () => {
  if (refreshTimer) clearInterval(refreshTimer);
});

init();
