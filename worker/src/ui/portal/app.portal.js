/**
 * Admin Portal Alpine.js application state, drawer/modal interactions, and drag-and-drop uploader.
 */
(function (global) {
  "use strict";

  const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$|^[a-z0-9]$/;
  const RESERVED_SLUGS = {
    api: true,
    healthz: true,
    "favicon.ico": true,
    "robots.txt": true,
    "llms.txt": true,
  };

  const TTL_MS = {
    "24h": 24 * 3600 * 1000,
    "7d": 7 * 24 * 3600 * 1000,
    "30d": 30 * 24 * 3600 * 1000,
  };

  const UPDATE_CACHE_TTL_MS = 24 * 3600 * 1000;
  const GITHUB_LATEST_RELEASE_API = "https://api.github.com/repos/minorcell/mshare/releases/latest";
  const GITHUB_RELEASES_FALLBACK_URL = "https://github.com/minorcell/mshare/releases/latest";

  function parseStableSemver(raw) {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(raw || "").trim());
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  }

  function isNewerVersion(latest, current) {
    const a = parseStableSemver(latest);
    const b = parseStableSemver(current);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return false;
  }

  function sanitizeSlug(raw) {
    return String(raw || "")
      .toLowerCase()
      .replace(/\.html?$/i, "")
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 64);
  }

  function isValidSlug(slug) {
    return SLUG_RE.test(slug) && !RESERVED_SLUGS[slug];
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + " B";
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
    return (bytes / (1024 * 1024)).toFixed(2) + " MB";
  }

  const STATUS_ORDER = {
    active: 0,
    expired: 1,
    revoked: 2,
  };

  function getStatus(item) {
    if (!item.enabled) return "revoked";
    if (item.expired) return "expired";
    return "active";
  }

  function compareShares(a, b) {
    const rankDiff = STATUS_ORDER[getStatus(a)] - STATUS_ORDER[getStatus(b)];
    if (rankDiff !== 0) return rankDiff;
    return String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
  }

  function formatExpiry(expiresAt, expired) {
    if (!expiresAt) return "Never";
    const diffMs = Date.parse(expiresAt) - Date.now();
    const absHours = Math.round(Math.abs(diffMs) / 3600000);
    if (expired || diffMs <= 0) {
      return absHours < 24
        ? "Expired " + Math.max(1, absHours) + "h ago"
        : "Expired " + Math.round(absHours / 24) + "d ago";
    }
    if (absHours < 48) return "In " + Math.max(1, absHours) + "h";
    return "In " + Math.round(absHours / 24) + "d";
  }

  function formatExactDate(iso) {
    if (!iso) return "Never expires";
    return new Date(iso).toLocaleString();
  }

  function previewTtlDate(ttlChoice, currentExpiresAt) {
    if (ttlChoice === "keep") {
      return currentExpiresAt
        ? "Keeps current expiry: " + formatExactDate(currentExpiresAt)
        : "Keeps current expiry: Never expires";
    }
    if (ttlChoice === "never") {
      return "Will never expire";
    }
    const offset = TTL_MS[ttlChoice];
    if (!offset) return "";
    return "Will expire on: " + new Date(Date.now() + offset).toLocaleString();
  }

  function readAllDirectoryEntries(reader) {
    return new Promise(function (resolve, reject) {
      const entries = [];
      function readBatch() {
        reader.readEntries(function (batch) {
          if (!batch.length) {
            resolve(entries);
            return;
          }
          for (let i = 0; i < batch.length; i += 1) {
            entries.push(batch[i]);
          }
          readBatch();
        }, reject);
      }
      readBatch();
    });
  }

  async function collectEntryFiles(entry, prefix) {
    if (entry.isFile) {
      const file = await new Promise(function (resolve, reject) {
        entry.file(resolve, reject);
      });
      return [{ relPath: prefix ? prefix + "/" + entry.name : entry.name, file: file }];
    }
    if (entry.isDirectory) {
      const reader = entry.createReader();
      const children = await readAllDirectoryEntries(reader);
      const nextPrefix = prefix ? prefix + "/" + entry.name : entry.name;
      const out = [];
      for (let i = 0; i < children.length; i += 1) {
        // eslint-disable-next-line no-await-in-loop -- Traverse directory tree sequentially
        const nested = await collectEntryFiles(children[i], nextPrefix);
        for (let j = 0; j < nested.length; j += 1) {
          out.push(nested[j]);
        }
      }
      return out;
    }
    return [];
  }

  function normalizeUploadFiles(rawFiles) {
    const filtered = rawFiles.filter(function (entry) {
      const base = entry.relPath.split("/").pop() || "";
      return base !== ".DS_Store" && base !== "Thumbs.db" && !entry.relPath.includes("..");
    });
    if (filtered.length === 1 && /\.html?$/i.test(filtered[0].relPath)) {
      const originalName = filtered[0].relPath.split("/").pop() || "index.html";
      return {
        files: [{ relPath: "index.html", file: filtered[0].file }],
        suggestedSlug: sanitizeSlug(originalName),
        mappedSingleHtml: originalName,
      };
    }

    // If all files share a single top-level directory (folder upload), strip that wrapper directory.
    let suggestedSlug = "";
    const firstSegments = new Set(
      filtered.map(function (entry) {
        const parts = entry.relPath.split("/").filter(Boolean);
        return parts.length > 1 ? parts[0] : "";
      }),
    );
    let normalized = filtered;
    if (firstSegments.size === 1) {
      const onlyRoot = Array.from(firstSegments)[0];
      if (onlyRoot) {
        suggestedSlug = sanitizeSlug(onlyRoot);
        normalized = filtered.map(function (entry) {
          const parts = entry.relPath.split("/").filter(Boolean);
          return { relPath: parts.slice(1).join("/"), file: entry.file };
        });
      }
    }
    return {
      files: normalized.filter(function (e) {
        return e.relPath.length > 0;
      }),
      suggestedSlug: suggestedSlug,
      mappedSingleHtml: "",
    };
  }

  function refreshLucideIcons() {
    if (global.lucide && typeof global.lucide.createIcons === "function") {
      global.lucide.createIcons();
    }
  }

  global.msharePortal = function msharePortal() {
    const api = global.MsharePortalApi;

    return {
      view: "loading", // loading | login | dashboard
      hostLabel: global.location.host,
      theme: document.documentElement.getAttribute("data-theme") || "light",

      // Login state
      loginToken: "",
      loginReveal: false,
      loginError: "",
      loginBusy: false,

      // Dashboard state
      items: [],
      search: "",
      statusFilter: "all",
      refreshing: false,
      cleaningUp: false,
      busySlugs: {},
      openCopyMenuSlug: "",
      copiedKey: "",
      copiedTimer: null,

      // Version & update awareness state
      workerVersion: "",
      updateCheckDisabled: false,
      updateChecked: false,
      latestVersion: "",
      latestReleaseUrl: GITHUB_RELEASES_FALLBACK_URL,
      updateAvailable: false,
      updateDismissed: false,
      upgradeOpen: false,

      // Toast state
      toastMessage: "",
      toastTone: "neutral",
      toastVisible: false,
      toastTimer: null,

      // Manage Drawer state
      drawerOpen: false,
      selectedSlug: "",
      revealPasscode: false,
      confirmRotate: false,
      confirmDelete: false,
      rotatedNotice: false,
      savingPolicy: false,
      rotatingToken: false,
      deletingShare: false,
      draft: {
        description: "",
        mode: "token",
        ttl: "keep",
        spa: false,
        indexable: false,
      },

      // Upload Modal state
      uploadOpen: false,
      dragActive: false,
      uploadFiles: [],
      uploadMappedHtml: "",
      uploadSlug: "",
      uploadDescription: "",
      uploadPresetSlug: "",
      uploadMode: "token",
      uploadTtl: "7d",
      uploadSpa: false,
      uploadIndexable: false,
      uploading: false,
      uploadPhase: "",
      uploadCompleted: 0,
      uploadTotal: 0,
      uploadCurrentFile: "",
      uploadError: "",
      uploadResult: null,
      uploadAbortController: null,

      init: function () {
        const self = this;
        this.$nextTick(refreshLucideIcons);
        this.loadShares().catch(function () {
          self.view = "login";
          self.$nextTick(refreshLucideIcons);
        });
      },

      get activeCount() {
        return this.items.filter(function (it) {
          return getStatus(it) === "active";
        }).length;
      },

      get totalVisits() {
        return this.items.reduce(function (sum, it) {
          return sum + (Number(it.visits) || 0);
        }, 0);
      },

      get protectedCount() {
        return this.items.filter(function (it) {
          return it.mode !== "public";
        }).length;
      },

      get publicCount() {
        return this.items.length - this.protectedCount;
      },

      get expiringSoonCount() {
        const now = Date.now();
        return this.items.filter(function (it) {
          if (!it.expiresAt || !it.enabled || it.expired) return false;
          const left = Date.parse(it.expiresAt) - now;
          return left > 0 && left <= 48 * 3600 * 1000;
        }).length;
      },

      get filteredItems() {
        const query = this.search.trim().toLowerCase();
        const filter = this.statusFilter;
        return this.items
          .filter(function (it) {
            const st = getStatus(it);
            if (filter !== "all" && st !== filter) return false;
            if (!query) return true;
            return (
              it.slug.toLowerCase().includes(query) ||
              String(it.description || "")
                .toLowerCase()
                .includes(query)
            );
          })
          .toSorted(compareShares);
      },

      get selectedItem() {
        const slug = this.selectedSlug;
        return (
          this.items.find(function (it) {
            return it.slug === slug;
          }) || null
        );
      },

      get isPolicyDirty() {
        const it = this.selectedItem;
        if (!it) return false;
        const effectiveIndexable = this.draft.mode === "public" ? this.draft.indexable : false;
        return (
          this.draft.description !== (it.description || "") ||
          this.draft.mode !== it.mode ||
          this.draft.ttl !== "keep" ||
          this.draft.spa !== Boolean(it.spa) ||
          effectiveIndexable !== Boolean(it.indexable)
        );
      },

      get draftExpiryPreview() {
        const it = this.selectedItem;
        return previewTtlDate(this.draft.ttl, it ? it.expiresAt : null);
      },

      get uploadExpiryPreview() {
        return previewTtlDate(this.uploadTtl, null);
      },

      get uploadTotalBytes() {
        return this.uploadFiles.reduce(function (sum, entry) {
          return sum + (entry.file.size || 0);
        }, 0);
      },

      get uploadHasIndexHtml() {
        return this.uploadFiles.some(function (entry) {
          return entry.relPath === "index.html";
        });
      },

      get uploadSlugValid() {
        return isValidSlug(this.uploadSlug.trim());
      },

      get uploadSlugExists() {
        const slug = this.uploadSlug.trim();
        return this.items.some(function (it) {
          return it.slug === slug;
        });
      },

      get uploadPercent() {
        if (!this.uploadTotal) return 0;
        return Math.round((this.uploadCompleted / this.uploadTotal) * 100);
      },

      get canPublishUpload() {
        return !this.uploading && this.uploadFiles.length > 0 && this.uploadSlugValid;
      },

      statusOf: getStatus,
      formatExpiry: formatExpiry,
      formatExactDate: formatExactDate,
      formatBytes: formatBytes,

      modeLabel: function (mode) {
        if (mode === "password") return "Password";
        if (mode === "public") return "Public";
        return "Token";
      },

      modeDescription: function (mode) {
        if (mode === "password") {
          return "URL ?token= is ignored; visitors must enter the passcode on the unlock gate.";
        }
        if (mode === "public") {
          return "No passcode required; still honors revocation and expiration. Noindex by default.";
        }
        return "One-click ?token= link unlocks and strips the query string via 302 redirect.";
      },

      showToast: function (msg, tone) {
        const self = this;
        this.toastMessage = msg;
        this.toastTone = tone || "neutral";
        this.toastVisible = true;
        clearTimeout(this.toastTimer);
        this.toastTimer = setTimeout(function () {
          self.toastVisible = false;
        }, 2800);
      },

      toggleTheme: function () {
        const next = this.theme === "dark" ? "light" : "dark";
        this.theme = next;
        document.documentElement.setAttribute("data-theme", next);
        try {
          localStorage.setItem("mshare_theme", next);
        } catch {}
        this.$nextTick(refreshLucideIcons);
      },

      handleEscape: function () {
        if (this.openCopyMenuSlug) {
          this.openCopyMenuSlug = "";
          return;
        }
        if (this.upgradeOpen) {
          this.closeUpgradeModal();
          return;
        }
        if (this.uploadOpen && !this.uploading) {
          this.closeUploadModal();
          return;
        }
        if (this.drawerOpen) {
          this.closeDrawer();
        }
      },

      submitLogin: async function () {
        const token = this.loginToken.trim();
        if (!token || this.loginBusy) return;
        this.loginBusy = true;
        this.loginError = "";
        try {
          await api.login(token);
          this.loginToken = "";
          this.loginReveal = false;
          await this.loadShares();
        } catch (err) {
          this.loginError = err && err.message ? err.message : "Invalid admin token.";
        } finally {
          this.loginBusy = false;
        }
      },

      signOut: async function () {
        await api.logout();
        this.items = [];
        this.closeDrawer();
        this.uploadOpen = false;
        this.upgradeOpen = false;
        this.view = "login";
        this.loginError = "";
        this.$nextTick(refreshLucideIcons);
      },

      isBusy: function (slug) {
        return Boolean(this.busySlugs[slug]);
      },

      isCopied: function (key) {
        return this.copiedKey === key;
      },

      markInPlaceDone: function (key, durationMs) {
        const self = this;
        this.copiedKey = key;
        clearTimeout(this.copiedTimer);
        this.copiedTimer = setTimeout(function () {
          if (self.copiedKey === key) {
            self.copiedKey = "";
          }
        }, durationMs || 1600);
      },

      loadShares: async function (manual) {
        if (manual) this.refreshing = true;
        try {
          const data = await api.listShares();
          this.items = data.items || [];
          if (typeof data.workerVersion === "string") {
            this.workerVersion = data.workerVersion;
          }
          if (typeof data.updateCheckDisabled === "boolean") {
            this.updateCheckDisabled = data.updateCheckDisabled;
          }
          this.view = "dashboard";
          this.checkForUpdates();
          if (this.drawerOpen && !this.selectedItem) {
            this.closeDrawer();
          }
          if (manual) {
            this.markInPlaceDone("topbar:refresh", 1200);
          }
        } catch (err) {
          if (err && err.code === "unauthorized") {
            this.view = "login";
            this.closeDrawer();
          } else if (manual) {
            this.showToast((err && err.message) || "Failed to refresh", "danger");
          }
          throw err;
        } finally {
          this.refreshing = false;
          this.$nextTick(refreshLucideIcons);
        }
      },

      triggerCleanup: async function () {
        if (this.cleaningUp) return;
        this.cleaningUp = true;
        try {
          const res = await api.runCleanup();
          const objects = (res.deletedExpiredObjects || 0) + (res.deletedOrphanObjects || 0);
          this.showToast(
            "Cleaned " +
              (res.deletedExpiredShares || 0) +
              " expired shares and " +
              objects +
              " R2 objects",
          );
          await this.loadShares();
        } catch (err) {
          if (err && err.code === "unauthorized") {
            this.view = "login";
          } else {
            this.showToast((err && err.message) || "Cleanup failed", "danger");
          }
        } finally {
          this.cleaningUp = false;
        }
      },

      copyText: async function (text, key) {
        try {
          await navigator.clipboard.writeText(text);
          if (key) {
            this.markInPlaceDone(key, 1600);
          }
        } catch {
          this.showToast("Clipboard copy failed", "danger");
        }
      },

      handleQuickCopy: function (item) {
        if (item.mode === "password") {
          this.openCopyMenuSlug = this.openCopyMenuSlug === item.slug ? "" : item.slug;
          this.$nextTick(refreshLucideIcons);
          return;
        }
        this.openCopyMenuSlug = "";
        this.copyText(item.shareUrl, "row:" + item.slug);
      },

      toggleEnabled: async function (item, event) {
        if (this.busySlugs[item.slug]) return;
        const nextEnabled = !item.enabled;
        if (event && event.target) {
          event.target.checked = item.enabled;
        }
        this.busySlugs[item.slug] = true;
        try {
          const updated = await api.patchShare(item.slug, { enabled: nextEnabled });
          this.replaceItem(updated);
          if (nextEnabled && updated.expired) {
            this.showToast(
              "/" + item.slug + "/ enabled, but it is still expired — extend in Manage",
            );
          }
        } catch (err) {
          if (err && err.code === "unauthorized") {
            this.view = "login";
          } else {
            this.showToast((err && err.message) || "Failed to update status", "danger");
          }
        } finally {
          delete this.busySlugs[item.slug];
        }
      },

      replaceItem: function (updated) {
        const idx = this.items.findIndex(function (it) {
          return it.slug === updated.slug;
        });
        if (idx === -1) {
          this.items.unshift(updated);
          this.$nextTick(refreshLucideIcons);
        } else {
          this.items.splice(idx, 1, updated);
        }
      },

      openDrawer: function (item) {
        this.openCopyMenuSlug = "";
        this.selectedSlug = item.slug;
        this.revealPasscode = false;
        this.confirmRotate = false;
        this.confirmDelete = false;
        this.rotatedNotice = false;
        this.resetDraft(item);
        this.drawerOpen = true;
        this.$nextTick(refreshLucideIcons);
      },

      resetDraft: function (item) {
        const target = item || this.selectedItem;
        if (!target) return;
        this.draft = {
          description: target.description || "",
          mode: target.mode,
          ttl: "keep",
          spa: Boolean(target.spa),
          indexable: Boolean(target.indexable),
        };
      },

      closeDrawer: function () {
        this.drawerOpen = false;
        this.confirmRotate = false;
        this.confirmDelete = false;
        this.rotatedNotice = false;
      },

      selectDraftMode: function (mode) {
        this.draft.mode = mode;
        if (mode !== "public") {
          this.draft.indexable = false;
        }
      },

      savePolicy: async function () {
        const item = this.selectedItem;
        if (!item || !this.isPolicyDirty || this.savingPolicy) return;
        this.savingPolicy = true;
        const payload = {
          description: this.draft.description,
          mode: this.draft.mode,
          spa: Boolean(this.draft.spa),
          indexable: this.draft.mode === "public" ? Boolean(this.draft.indexable) : false,
        };
        if (this.draft.ttl !== "keep") {
          payload.ttl = this.draft.ttl;
        }
        try {
          const updated = await api.patchShare(item.slug, payload);
          this.replaceItem(updated);
          this.resetDraft(updated);
          this.showToast("Saved settings for /" + item.slug + "/");
        } catch (err) {
          if (err && err.code === "unauthorized") {
            this.view = "login";
          } else {
            this.showToast((err && err.message) || "Failed to save settings", "danger");
          }
        } finally {
          this.savingPolicy = false;
          this.$nextTick(refreshLucideIcons);
        }
      },

      executeRotate: async function () {
        const item = this.selectedItem;
        if (!item || this.rotatingToken) return;
        this.rotatingToken = true;
        try {
          const updated = await api.patchShare(item.slug, { rotateToken: true });
          this.replaceItem(updated);
          this.confirmRotate = false;
          this.revealPasscode = true;
          this.rotatedNotice = true;
          this.showToast("Passcode rotated — previous links and cookies invalidated");
        } catch (err) {
          if (err && err.code === "unauthorized") {
            this.view = "login";
          } else {
            this.showToast((err && err.message) || "Failed to rotate passcode", "danger");
          }
        } finally {
          this.rotatingToken = false;
          this.$nextTick(refreshLucideIcons);
        }
      },

      executeDelete: async function () {
        const item = this.selectedItem;
        if (!item || this.deletingShare) return;
        this.deletingShare = true;
        try {
          await api.deleteShare(item.slug);
          const removedSlug = item.slug;
          this.items = this.items.filter(function (it) {
            return it.slug !== removedSlug;
          });
          this.closeDrawer();
          this.showToast("Permanently deleted /" + removedSlug + "/");
        } catch (err) {
          if (err && err.code === "unauthorized") {
            this.view = "login";
          } else {
            this.showToast((err && err.message) || "Failed to delete share", "danger");
          }
        } finally {
          this.deletingShare = false;
        }
      },

      // --- Upload Modal ---
      openUploadModal: function (presetSlug) {
        this.openCopyMenuSlug = "";
        this.uploadOpen = true;
        this.dragActive = false;
        this.uploadFiles = [];
        this.uploadMappedHtml = "";
        const targetSlug = presetSlug || "";
        const existing = targetSlug
          ? this.items.find(function (it) {
              return it.slug === targetSlug;
            })
          : null;
        this.uploadSlug = targetSlug;
        this.uploadPresetSlug = targetSlug;
        this.uploadDescription = existing ? existing.description || "" : "";
        this.uploadMode = existing ? existing.mode : "token";
        this.uploadTtl = "7d";
        this.uploadSpa = existing ? Boolean(existing.spa) : false;
        this.uploadIndexable = existing ? Boolean(existing.indexable) : false;
        this.uploading = false;
        this.uploadPhase = "";
        this.uploadCompleted = 0;
        this.uploadTotal = 0;
        this.uploadCurrentFile = "";
        this.uploadError = "";
        this.uploadResult = null;
        this.$nextTick(refreshLucideIcons);
      },

      closeUploadModal: function () {
        if (this.uploading) return;
        this.uploadOpen = false;
        this.dragActive = false;
      },

      selectUploadMode: function (mode) {
        this.uploadMode = mode;
        if (mode !== "public") {
          this.uploadIndexable = false;
        }
      },

      applySelectedFiles: function (rawFiles) {
        const normalized = normalizeUploadFiles(rawFiles);
        this.uploadFiles = normalized.files;
        this.uploadMappedHtml = normalized.mappedSingleHtml;
        this.uploadError = "";
        if (!this.uploadSlug && normalized.suggestedSlug) {
          this.uploadSlug = normalized.suggestedSlug;
        }
        this.$nextTick(refreshLucideIcons);
      },

      handleFileInput: function (event) {
        const list = event.target.files;
        if (!list || !list.length) return;
        const raw = [];
        for (let i = 0; i < list.length; i += 1) {
          const f = list[i];
          raw.push({
            relPath: f.webkitRelativePath || f.name,
            file: f,
          });
        }
        this.applySelectedFiles(raw);
        event.target.value = "";
      },

      handleDrop: async function (event) {
        this.dragActive = false;
        if (this.uploading) return;
        const dt = event.dataTransfer;
        if (!dt) return;

        const raw = [];
        const items = dt.items;
        if (items && items.length && typeof items[0].webkitGetAsEntry === "function") {
          const entries = [];
          for (let i = 0; i < items.length; i += 1) {
            const entry = items[i].webkitGetAsEntry();
            if (entry) entries.push(entry);
          }
          for (let i = 0; i < entries.length; i += 1) {
            // eslint-disable-next-line no-await-in-loop -- Traverse dropped entries sequentially
            const collected = await collectEntryFiles(entries[i], "");
            for (let j = 0; j < collected.length; j += 1) {
              raw.push(collected[j]);
            }
          }
        } else if (dt.files && dt.files.length) {
          for (let i = 0; i < dt.files.length; i += 1) {
            raw.push({ relPath: dt.files[i].name, file: dt.files[i] });
          }
        }
        if (raw.length) {
          this.applySelectedFiles(raw);
        }
      },

      startUpload: async function () {
        if (!this.canPublishUpload) return;
        const slug = this.uploadSlug.trim();
        this.uploading = true;
        this.uploadError = "";
        this.uploadResult = null;
        this.uploadCompleted = 0;
        this.uploadTotal = this.uploadFiles.length;
        this.uploadPhase = "uploading";
        const controller = new AbortController();
        this.uploadAbortController = controller;

        const self = this;
        try {
          const shouldSendDescription =
            this.uploadDescription.trim().length > 0 || Boolean(this.uploadPresetSlug);
          const created = await api.publishShare({
            slug: slug,
            files: this.uploadFiles,
            description: shouldSendDescription ? this.uploadDescription : undefined,
            mode: this.uploadMode,
            ttl: this.uploadTtl,
            spa: this.uploadSpa,
            indexable: this.uploadIndexable,
            signal: controller.signal,
            onProgress: function (p) {
              self.uploadPhase = p.phase;
              self.uploadCompleted = p.completed;
              self.uploadTotal = p.total;
              self.uploadCurrentFile = p.currentFile;
            },
          });
          this.replaceItem(created);
          this.uploadResult = created;
          this.showToast("Published /" + created.slug + "/");
        } catch (err) {
          if (err && err.name === "AbortError") {
            this.uploadError = "Upload cancelled. Existing shares were not modified.";
          } else if (err && err.code === "unauthorized") {
            this.uploadOpen = false;
            this.view = "login";
          } else {
            this.uploadError = (err && err.message) || "Upload failed. Please retry.";
          }
        } finally {
          this.uploading = false;
          this.uploadAbortController = null;
          this.$nextTick(refreshLucideIcons);
        }
      },

      cancelUpload: function () {
        if (this.uploadAbortController) {
          this.uploadAbortController.abort();
        }
      },

      applyUpdateRelease: function (latestVersion, releaseUrl) {
        const clean = String(latestVersion || "").replace(/^v/i, "");
        if (!clean || !isNewerVersion(clean, this.workerVersion)) {
          this.updateAvailable = false;
          return;
        }
        let dismissed = "";
        try {
          dismissed = localStorage.getItem("mshare_dismissed_update_version") || "";
        } catch {}
        this.latestVersion = clean;
        this.latestReleaseUrl = releaseUrl || GITHUB_RELEASES_FALLBACK_URL;
        this.updateAvailable = true;
        this.updateDismissed = dismissed === clean;
        this.$nextTick(refreshLucideIcons);
      },

      checkForUpdates: function () {
        if (this.updateChecked || this.updateCheckDisabled || !this.workerVersion) {
          return;
        }
        this.updateChecked = true;

        try {
          const cachedRaw = localStorage.getItem("mshare_update_check_v1");
          if (cachedRaw) {
            const cached = JSON.parse(cachedRaw);
            if (
              cached &&
              typeof cached.checkedAt === "number" &&
              Date.now() - cached.checkedAt < UPDATE_CACHE_TTL_MS &&
              typeof cached.latestVersion === "string"
            ) {
              this.applyUpdateRelease(cached.latestVersion, cached.releaseUrl);
              return;
            }
          }
        } catch {}

        const self = this;
        const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        const timer = controller
          ? setTimeout(function () {
              controller.abort();
            }, 5000)
          : null;

        fetch(GITHUB_LATEST_RELEASE_API, {
          headers: { Accept: "application/vnd.github+json" },
          signal: controller ? controller.signal : undefined,
        })
          .then(function (res) {
            if (!res.ok) return null;
            return res.json();
          })
          .then(function (release) {
            if (!release || typeof release.tag_name !== "string") return;
            const clean = release.tag_name.replace(/^v/i, "");
            const releaseUrl =
              typeof release.html_url === "string"
                ? release.html_url
                : GITHUB_RELEASES_FALLBACK_URL;
            try {
              localStorage.setItem(
                "mshare_update_check_v1",
                JSON.stringify({
                  checkedAt: Date.now(),
                  latestVersion: clean,
                  releaseUrl: releaseUrl,
                }),
              );
            } catch {}
            self.applyUpdateRelease(clean, releaseUrl);
          })
          .catch(function () {
            // Silent on offline / rate-limited environments
          })
          .finally(function () {
            if (timer) clearTimeout(timer);
          });
      },

      openUpgradeModal: function () {
        this.openCopyMenuSlug = "";
        this.upgradeOpen = true;
        this.$nextTick(refreshLucideIcons);
      },

      closeUpgradeModal: function () {
        this.upgradeOpen = false;
      },

      dismissUpdate: function () {
        if (this.latestVersion) {
          try {
            localStorage.setItem("mshare_dismissed_update_version", this.latestVersion);
          } catch {}
        }
        this.updateDismissed = true;
        this.upgradeOpen = false;
      },
    };
  };
})(window);
