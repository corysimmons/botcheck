/**
 * BotCheck - Content Script
 * Runs on x.com/twitter.com, scans the timeline DOM for tweet classification.
 * Only fully activates on /with_replies pages.
 */

(function () {
  "use strict";

  const STATE = {
    scanning: false,
    scrollInterval: null,
    processedTweets: new Set(),
    stats: {
      handle: null,
      originals: 0,
      replies: 0,
      retweets: 0,
      quotetweets: 0,
      timestamps: [],
      replyTimestamps: [],
      shortPosts: 0,
      measuredPosts: 0,
    },
  };

  function getProfileHandle() {
    const path = window.location.pathname;
    const match = path.match(/^\/([A-Za-z0-9_]+)\/?$/);
    if (match) return match[1].toLowerCase();

    const match2 = path.match(/^\/([A-Za-z0-9_]+)\/(posts|with_replies|replies|media|likes)/);
    if (match2) return match2[1].toLowerCase();

    return null;
  }

  function isProfilePage() {
    return getProfileHandle() !== null;
  }

  function isWithRepliesPage() {
    return /^\/[A-Za-z0-9_]+\/with_replies\/?$/.test(window.location.pathname);
  }

  function parseCount(str) {
    if (!str) return null;
    str = str.replace(/,/g, "").trim();
    const match = str.match(/^([\d.]+)\s*([KkMm]?)$/);
    if (!match) return null;
    let num = parseFloat(match[1]);
    const suffix = match[2].toUpperCase();
    if (suffix === "K") num *= 1000;
    else if (suffix === "M") num *= 1000000;
    return Math.round(num);
  }

  function scrapeProfileMeta() {
    const meta = { joinDate: null, followers: null, postCount: null };
    const handle = getProfileHandle();
    if (!handle) return meta;

    // Join date — "Joined Month Year"
    for (const span of document.querySelectorAll("span")) {
      const text = span.textContent.trim();
      const m = text.match(/^Joined\s+(\w+\s+\d{4})$/);
      if (m) {
        const d = new Date(m[1] + " 1");
        if (!isNaN(d.getTime())) meta.joinDate = d.getTime();
        break;
      }
    }

    // Followers count — link to /{handle}/verified_followers or /{handle}/followers
    for (const link of document.querySelectorAll("a")) {
      const href = (link.getAttribute("href") || "").toLowerCase();
      if (href === `/${handle}/verified_followers` || href === `/${handle}/followers`) {
        const text = link.textContent.trim();
        const m = text.match(/([\d,.]+[KkMm]?)\s/);
        if (m) meta.followers = parseCount(m[1]);
        break;
      }
    }

    // Post count — "X posts" in the profile header (can be in a span or div)
    for (const el of document.querySelectorAll("span, div")) {
      const text = el.textContent.trim();
      if (text === el.innerHTML.trim()) {
        const m = text.match(/^([\d,.]+[KkMm]?)\s+posts?$/i);
        if (m) {
          meta.postCount = parseCount(m[1]);
          break;
        }
      }
    }

    return meta;
  }

  function getTweetAuthor(article) {
    const avatar = article.querySelector('[data-testid^="UserAvatar-Container-"]');
    if (!avatar) return null;
    return avatar.getAttribute("data-testid").replace("UserAvatar-Container-", "").toLowerCase();
  }

  function classifyTweet(article) {
    const tweetText = article.innerText.slice(0, 200);
    const timeEl = article.querySelector("time");
    const fingerprint = tweetText.slice(0, 80) + (timeEl?.getAttribute("datetime") || "");

    if (STATE.processedTweets.has(fingerprint)) return null;
    STATE.processedTweets.add(fingerprint);

    let timestamp = null;
    if (timeEl) {
      const dt = timeEl.getAttribute("datetime");
      if (dt) timestamp = new Date(dt).getTime();
    }

    // Word count from the tweet's own text
    const tweetTextEl = article.querySelector('[data-testid="tweetText"]');
    const wordCount = tweetTextEl
      ? tweetTextEl.textContent.trim().split(/\s+/).filter((w) => w.length > 0).length
      : null;

    // Check for repost/retweet BEFORE author check (avatar is the original author)
    const socialContext = article.querySelector('[data-testid="socialContext"]');
    if (socialContext) {
      const text = socialContext.textContent.toLowerCase();
      if (text.includes("reposted") || text.includes("retweeted")) {
        return { type: "retweet", timestamp, wordCount };
      }
    }

    // Skip tweets not by the profile owner (conversation context)
    const author = getTweetAuthor(article);
    const profileHandle = getProfileHandle();
    if (author && profileHandle && author !== profileHandle) {
      return null;
    }

    // Check for "Replying to" text (can be in a span or div)
    for (const el of article.querySelectorAll("span, div")) {
      if (el.childElementCount === 0 || el.querySelector("a")) {
        const text = el.textContent.trim().toLowerCase();
        if (text.startsWith("replying to")) {
          return { type: "reply", timestamp, wordCount };
        }
      }
    }

    // Check for thread connector line (reply shown below a parent tweet)
    if (article.querySelector(".r-1bnu78o")) {
      return { type: "reply", timestamp, wordCount };
    }

    // Check for quote tweet
    const quoteTweet = article.querySelector('[data-testid="quoteTweet"]');
    const hasNestedTweet = article.querySelectorAll('[data-testid="tweetText"]').length > 1;
    if (quoteTweet || hasNestedTweet) {
      return { type: "quotetweet", timestamp, wordCount };
    }

    // Detect replies via thread context:
    // Standalone tweets have r-1igl3o0 on their wrapper div (visual separator)
    // Threaded tweets (replies) lack this separator
    // Thread parents have r-1ut4w64 on the article (connector going down)
    const wrapperDiv = article.parentElement?.parentElement;
    const isStandalone = !wrapperDiv || wrapperDiv.classList.contains("r-1igl3o0");
    if (!isStandalone && !article.classList.contains("r-1ut4w64")) {
      return { type: "reply", timestamp, wordCount };
    }

    return { type: "original", timestamp, wordCount };
  }

  function scanVisibleTweets() {
    if (!isWithRepliesPage()) return 0;

    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    let newCount = 0;

    for (const article of articles) {
      const result = classifyTweet(article);
      if (!result) continue;

      newCount++;

      if (result.timestamp) {
        STATE.stats.timestamps.push(result.timestamp);
      }

      if (result.wordCount !== null && (result.type === "original" || result.type === "reply")) {
        STATE.stats.measuredPosts++;
        if (result.wordCount <= 5) STATE.stats.shortPosts++;
      }

      switch (result.type) {
        case "retweet":
          STATE.stats.retweets++;
          break;
        case "reply":
          STATE.stats.replies++;
          if (result.timestamp) {
            STATE.stats.replyTimestamps.push(result.timestamp);
          }
          break;
        case "quotetweet":
          STATE.stats.quotetweets++;
          break;
        case "original":
          STATE.stats.originals++;
          break;
      }
    }

    if (newCount > 0) saveStats();
    return newCount;
  }

  function saveStats() {
    const handle = getProfileHandle();
    if (!handle) return;
    STATE.stats.handle = handle;

    const data = {
      handle,
      originals: STATE.stats.originals,
      replies: STATE.stats.replies,
      retweets: STATE.stats.retweets,
      quotetweets: STATE.stats.quotetweets,
      timestamps: STATE.stats.timestamps.slice(-5000),
      replyTimestamps: STATE.stats.replyTimestamps.slice(-5000),
      totalScanned: STATE.stats.originals + STATE.stats.replies + STATE.stats.retweets + STATE.stats.quotetweets,
      shortPosts: STATE.stats.shortPosts,
      measuredPosts: STATE.stats.measuredPosts,
      profileMeta: scrapeProfileMeta(),
      lastUpdated: Date.now(),
    };

    chrome.storage.local.set({ [`profile_${handle}`]: data });
  }

  function startAutoScroll() {
    if (STATE.scanning) return;
    STATE.scanning = true;

    let staleCount = 0;
    let lastTotal = 0;

    STATE.scrollInterval = setInterval(() => {
      scanVisibleTweets();
      const currentTotal = STATE.stats.timestamps.length;

      if (currentTotal === lastTotal) {
        staleCount++;
        if (staleCount > 8) { stopAutoScroll(); return; }
      } else {
        staleCount = 0;
      }
      lastTotal = currentTotal;
      window.scrollBy({ top: 800, behavior: "smooth" });
    }, 1200);
  }

  function stopAutoScroll() {
    STATE.scanning = false;
    if (STATE.scrollInterval) {
      clearInterval(STATE.scrollInterval);
      STATE.scrollInterval = null;
    }
  }

  function resetStats() {
    STATE.processedTweets.clear();
    STATE.stats = {
      handle: getProfileHandle(),
      originals: 0,
      replies: 0,
      retweets: 0,
      quotetweets: 0,
      timestamps: [],
      replyTimestamps: [],
      shortPosts: 0,
      measuredPosts: 0,
    };
  }

  const observer = new MutationObserver(() => {
    if (isWithRepliesPage()) scanVisibleTweets();
  });

  observer.observe(document.body, { childList: true, subtree: true });

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "getStats") {
      const handle = getProfileHandle();
      sendResponse({
        handle,
        isProfile: isProfilePage(),
        isWithReplies: isWithRepliesPage(),
        scanning: STATE.scanning,
        profileMeta: scrapeProfileMeta(),
        stats: {
          originals: STATE.stats.originals,
          replies: STATE.stats.replies,
          retweets: STATE.stats.retweets,
          quotetweets: STATE.stats.quotetweets,
          totalScanned: STATE.stats.originals + STATE.stats.replies + STATE.stats.retweets + STATE.stats.quotetweets,
          timestamps: STATE.stats.timestamps,
          replyTimestamps: STATE.stats.replyTimestamps,
          shortPosts: STATE.stats.shortPosts,
          measuredPosts: STATE.stats.measuredPosts,
        },
      });
    }

    if (msg.action === "startScan") {
      resetStats();
      scanVisibleTweets();
      startAutoScroll();
      sendResponse({ ok: true });
    }

    if (msg.action === "stopScan") {
      stopAutoScroll();
      sendResponse({ ok: true });
    }

    if (msg.action === "reset") {
      stopAutoScroll();
      resetStats();
      const handle = getProfileHandle();
      if (handle) chrome.storage.local.remove(`profile_${handle}`);
      sendResponse({ ok: true });
    }

    return true;
  });

  if (isWithRepliesPage()) scanVisibleTweets();

  let lastPath = window.location.pathname;
  setInterval(() => {
    if (window.location.pathname !== lastPath) {
      lastPath = window.location.pathname;
      stopAutoScroll();
      resetStats();
      if (isWithRepliesPage()) setTimeout(scanVisibleTweets, 1500);
    }
  }, 500);
})();
