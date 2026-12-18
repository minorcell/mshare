/**
 * Admin Portal same-origin API client (HttpOnly cookie session, zero Web Storage tokens).
 */
(function (global) {
  "use strict";

  const UPLOAD_CONCURRENCY = 6;

  async function api(path, init) {
    const opts = Object.assign({ credentials: "same-origin" }, init || {});
    const headers = Object.assign({}, opts.headers || {});
    if (opts.body !== undefined && typeof opts.body === "string" && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    opts.headers = headers;

    const res = await fetch("/api" + path, opts);
    if (res.status === 401) {
      const err = new Error("unauthorized");
      err.code = "unauthorized";
      throw err;
    }
    if (!res.ok) {
      const data = await res.json().catch(function () {
        return {};
      });
      const err = new Error(data.message || "Request failed (" + res.status + ")");
      err.status = res.status;
      err.code = data.error || "request_failed";
      throw err;
    }
    return res.json();
  }

  async function login(token) {
    const res = await fetch("/api/auth/login", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: token }),
    });
    if (!res.ok) {
      const data = await res.json().catch(function () {
        return {};
      });
      throw new Error(data.message || "Invalid admin token. Please try again.");
    }
    return res.json();
  }

  async function logout() {
    await fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).catch(function () {});
  }

  function listShares() {
    return api("/shares");
  }

  function patchShare(slug, payload) {
    return api("/shares/" + encodeURIComponent(slug), {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  }

  function deleteShare(slug) {
    return api("/shares/" + encodeURIComponent(slug), {
      method: "DELETE",
    });
  }

  function runCleanup() {
    return api("/cleanup", { method: "POST" });
  }

  function encodeRelPath(relPath) {
    return relPath
      .split("/")
      .filter(Boolean)
      .map(function (seg) {
        return encodeURIComponent(seg);
      })
      .join("/");
  }

  function generateRev() {
    const ts = Date.now().toString(36);
    const bytes = new Uint8Array(4);
    crypto.getRandomValues(bytes);
    let hex = "";
    for (let i = 0; i < bytes.length; i += 1) {
      hex += bytes[i].toString(16).padStart(2, "0");
    }
    return "r_" + ts + "_" + hex;
  }

  /**
   * Upload an array of { relPath: string, file: File } with bounded concurrency,
   * then atomically commit the revision only if every file succeeds.
   */
  async function publishShare(options) {
    const slug = options.slug;
    const files = options.files;
    const rev = options.rev || generateRev();
    const signal = options.signal;
    const onProgress = options.onProgress || function () {};

    let completed = 0;
    let nextIndex = 0;
    let failedError = null;
    const total = files.length;

    onProgress({ phase: "uploading", completed: 0, total: total, currentFile: "" });

    async function uploadSingleFile(entry) {
      const uploadUrl =
        "/api/shares/" +
        encodeURIComponent(slug) +
        "/revisions/" +
        encodeURIComponent(rev) +
        "/files/" +
        encodeRelPath(entry.relPath);
      const headers = {};
      if (entry.file.type) {
        headers["Content-Type"] = entry.file.type;
      }
      const res = await fetch(uploadUrl, {
        method: "PUT",
        credentials: "same-origin",
        headers: headers,
        body: entry.file,
        signal: signal,
      });
      if (res.status === 401) {
        const err = new Error("unauthorized");
        err.code = "unauthorized";
        throw err;
      }
      if (!res.ok) {
        const data = await res.json().catch(function () {
          return {};
        });
        throw new Error(
          "Failed uploading " + entry.relPath + ": " + (data.message || "HTTP " + res.status),
        );
      }
      completed += 1;
      onProgress({
        phase: "uploading",
        completed: completed,
        total: total,
        currentFile: entry.relPath,
      });
    }

    async function worker() {
      while (nextIndex < total && !failedError) {
        if (signal && signal.aborted) {
          throw new DOMException("Upload cancelled.", "AbortError");
        }
        const idx = nextIndex;
        nextIndex += 1;
        try {
          // eslint-disable-next-line no-await-in-loop -- Worker pool processes queued files sequentially
          await uploadSingleFile(files[idx]);
        } catch (err) {
          if (!failedError) {
            failedError = err;
          }
          throw err;
        }
      }
    }

    const poolSize = Math.min(UPLOAD_CONCURRENCY, total);
    const workers = [];
    for (let i = 0; i < poolSize; i += 1) {
      workers.push(worker());
    }
    await Promise.all(workers);

    if (signal && signal.aborted) {
      throw new DOMException("Upload cancelled.", "AbortError");
    }

    onProgress({ phase: "committing", completed: total, total: total, currentFile: "" });

    const commitPayload = {
      rev: rev,
      mode: options.mode,
      ttl: options.ttl,
      spa: Boolean(options.spa),
      indexable: options.mode === "public" ? Boolean(options.indexable) : false,
    };
    if (options.description !== undefined) {
      commitPayload.description = options.description;
    }

    return api("/shares/" + encodeURIComponent(slug) + "/commit", {
      method: "POST",
      body: JSON.stringify(commitPayload),
      signal: signal,
    });
  }

  global.MsharePortalApi = {
    api: api,
    login: login,
    logout: logout,
    listShares: listShares,
    patchShare: patchShare,
    deleteShare: deleteShare,
    runCleanup: runCleanup,
    publishShare: publishShare,
  };
})(window);
