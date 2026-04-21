console.log("Ad Library Research Exporter popup loaded - clean-v1");

const statusEl = document.getElementById("status");
const capturedCountEl = document.getElementById("capturedCount");
const savedCountEl = document.getElementById("savedCount");
const captureBtn = document.getElementById("captureBtn");
const exportBtn = document.getElementById("exportBtn");
const clearBtn = document.getElementById("clearBtn");

function setStatus(message) {
  statusEl.textContent = message;
}

function updateCounts(captured, saved) {
  capturedCountEl.textContent = String(captured);
  savedCountEl.textContent = String(saved);
}

async function getSavedAds() {
  const result = await chrome.storage.local.get(["savedAds"]);
  return result.savedAds || [];
}

async function refreshSavedCount() {
  const savedAds = await getSavedAds();
  updateCounts(0, savedAds.length);
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

function isSupportedAdLibraryUrl(url) {
  try {
    const parsed = new URL(url);
    return (
      ["facebook.com", "www.facebook.com"].includes(parsed.hostname) &&
      parsed.pathname.includes("/ads/library")
    );
  } catch {
    return false;
  }
}

function dedupeAds(rows) {
  const seen = new Set();
  const output = [];

  for (const row of rows) {
    const key = [
      row.advertiser || "",
      (row.ad_copy || "").slice(0, 120),
      row.image_urls || ""
    ].join("||");

    if (!seen.has(key)) {
      seen.add(key);
      output.push(row);
    }
  }

  return output;
}

captureBtn.addEventListener("click", async () => {
  try {
    setStatus("Capturing visible ads...");
    const tab = await getActiveTab();

    if (!tab?.id) {
      setStatus("No active tab found.");
      return;
    }

    if (!isSupportedAdLibraryUrl(tab.url)) {
      setStatus("Open a Meta Ad Library page first.");
      return;
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        console.log("Ad Library scraper loaded - clean-v1");

        function isVisible(el) {
          if (!el) return false;
          const style = window.getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return (
            style.display !== "none" &&
            style.visibility !== "hidden" &&
            rect.width > 0 &&
            rect.height > 0
          );
        }

        function cleanText(text) {
          return (text || "")
            .replace(/\u200b/g, "")
            .replace(/\s+/g, " ")
            .trim();
        }

        function normalizeImageUrl(value) {
          const raw = String(value || "")
            .replace(/&amp;/g, "&")
            .replace(/\\u0026/g, "&")
            .trim();

          if (!raw || raw.startsWith("blob:") || raw.startsWith("data:")) return "";

          try {
            return new URL(raw, window.location.href).href;
          } catch {
            return "";
          }
        }

        function getSrcsetUrls(img) {
          const srcset = img.getAttribute("srcset");
          if (!srcset) return [];

          return srcset
            .split(",")
            .map(item => item.trim().split(/\s+/)[0])
            .map(normalizeImageUrl)
            .filter(Boolean);
        }

        function getBestImageUrl(img) {
          if (!img) return "";

          const candidates = [
            img.currentSrc,
            img.src,
            img.getAttribute("src"),
            img.getAttribute("data-src"),
            img.getAttribute("data-lazy-src"),
            ...getSrcsetUrls(img)
          ].map(normalizeImageUrl).filter(Boolean);

          return [...new Set(candidates)][0] || "";
        }

        function chooseLandingUrl(container) {
          const links = Array.from(container.querySelectorAll("a"))
            .map(a => a.href)
            .filter(Boolean);

          const uniqueLinks = [...new Set(links)];

          const external = uniqueLinks.find(link => {
            try {
              const url = new URL(link);
              const host = url.hostname.toLowerCase();
              return !(
                host.includes("facebook.com") ||
                host.includes("fb.com") ||
                host.includes("instagram.com") ||
                host.includes("meta.com")
              );
            } catch {
              return false;
            }
          });

          return external || uniqueLinks[0] || "";
        }

        function extractAdvertiser(text) {
          const lines = (text || "")
            .split("\n")
            .map(line => line.trim())
            .filter(Boolean);

          const ignored = new Set([
            "Sponsored",
            "Open Dropdown",
            "See summary details",
            "Platforms"
          ]);

          for (const line of lines) {
            if (
              line.length >= 2 &&
              line.length <= 40 &&
              !ignored.has(line) &&
              !/^\d+\s+ads?$/i.test(line)
            ) {
              return line;
            }
          }

          return "";
        }

        function looksAdLike(text) {
          const t = (text || "").toLowerCase();
          return (
            t.includes("sponsored") ||
            t.includes("started running on") ||
            t.includes("shop now") ||
            t.includes("learn more")
          );
        }

        function getCandidateContainers() {
          const all = Array.from(document.querySelectorAll("div, article, section"));
          const candidates = all.filter(el => {
            if (!isVisible(el)) return false;

            const text = cleanText(el.innerText || el.textContent || "");
            const rect = el.getBoundingClientRect();
            const hasImage = el.querySelector("img");

            return (
              text.length > 80 &&
              rect.width > 250 &&
              rect.height > 120 &&
              hasImage
            );
          });

          return candidates.filter(candidate => {
            return !candidates.some(other => {
              return other !== candidate && candidate.contains(other);
            });
          });
        }

        function dedupeRows(rows) {
          const seen = new Set();
          const output = [];

          for (const row of rows) {
            const key = [
              row.advertiser || "",
              (row.ad_copy || "").slice(0, 120),
              row.image_urls || ""
            ].join("||");

            if (!seen.has(key)) {
              seen.add(key);
              output.push(row);
            }
          }

          return output;
        }

        const sourcePageUrl = window.location.href;
        const candidates = getCandidateContainers();

        console.log("capture start");
        console.log("candidate containers:", candidates.length);

        const rows = candidates
          .map(container => {
            const rawText = (container.innerText || container.textContent || "").trim();
            const text = cleanText(rawText);

            if (!looksAdLike(text)) return null;

            const images = Array.from(container.querySelectorAll("img"))
              .map(getBestImageUrl)
              .filter(Boolean);

            const uniqueImages = [...new Set(images)];

            if (!uniqueImages.length) return null;

            return {
              advertiser: extractAdvertiser(rawText),
              ad_copy: text,
              landing_page_url: chooseLandingUrl(container),
              image_urls: uniqueImages.join(" | "),
              source_page_url: sourcePageUrl
            };
          })
          .filter(Boolean);

        const deduped = dedupeRows(rows);

        console.log("extracted rows:", deduped.length);
        console.log("preview rows:", deduped.slice(0, 3));

        return { ads: deduped };
      }
    });

    const payload = results?.[0]?.result;
    const newAds = payload?.ads || [];
    const savedAds = await getSavedAds();
    const mergedAds = dedupeAds([...savedAds, ...newAds]);

    await chrome.storage.local.set({ savedAds: mergedAds });

    updateCounts(newAds.length, mergedAds.length);
    setStatus(`Captured ${newAds.length} visible ads. ${mergedAds.length} saved.`);
  } catch (error) {
    console.error(error);
    setStatus(`Error: ${error.message}`);
  }
});

exportBtn.addEventListener("click", async () => {
  try {
    const savedAds = await getSavedAds();

    if (!savedAds.length) {
      setStatus("No rows to export.");
      return;
    }

    const headers = [
      "advertiser",
      "ad_copy",
      "landing_page_url",
      "image_urls",
      "source_page_url"
    ];

    const escapeCsv = (value) => {
      const text = String(value || "");
      return `"${text.replace(/"/g, '""').replace(/\n/g, " ").replace(/\r/g, " ")}"`;
    };

    const rows = [
      headers.join(","),
      ...savedAds.map(row => headers.map(h => escapeCsv(row[h])).join(","))
    ];

    const csvContent = rows.join("\n");

    const response = await chrome.runtime.sendMessage({
      type: "DOWNLOAD_CSV",
      csvContent,
      filename: `ad-library-research-export-${Date.now()}.csv`
    });

    if (!response?.ok) {
      throw new Error(response?.error || "Download failed.");
    }

    setStatus(`Exported ${savedAds.length} rows to CSV.`);
    updateCounts(Number(capturedCountEl.textContent || 0), savedAds.length);
  } catch (error) {
    console.error(error);
    setStatus(`Export error: ${error.message}`);
  }
});

clearBtn.addEventListener("click", async () => {
  await chrome.storage.local.set({ savedAds: [] });
  updateCounts(0, 0);
  setStatus("Saved data cleared.");
});

refreshSavedCount();
