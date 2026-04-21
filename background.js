chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "DOWNLOAD_CSV") {
    const url = `data:text/csv;charset=utf-8,${encodeURIComponent("\uFEFF" + message.csvContent)}`;

    chrome.downloads.download(
      {
        url,
        filename: message.filename,
        saveAs: true
      },
      (downloadId) => {
        if (chrome.runtime.lastError) {
          sendResponse({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }

        sendResponse({ ok: true, downloadId });
      }
    );

    return true;
  }
});
