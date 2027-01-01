import { syncHtmlSubtitleClearance } from "./subtitleOverlayClearance.js";
import * as internals from "./playerScreenContext.js";

// A resume seek must be confirmed against the real clock a moment after it is
// applied: sources without HTTP Range support let the native seek "succeed"
// while playback restarts from 0, so trusting the first sample made the
// player resume from the beginning with no explanation.
const RESUME_VERIFY_DELAY_MS = 3000;
// The restore target is clamped to duration - 3 s; anything this close to it
// counts as reached.
const RESUME_VERIFY_MIN_DISTANCE_SECONDS = 5;
// Cap on deferred checks (native seek still in flight or position applied
// while AVPlay was still IDLE) so a stuck seek cannot postpone the verdict
// forever.
const RESUME_VERIFY_MAX_DEFERRED_RUNS = 5;

function resumePlaybackHost(url) {
  // Host only, never the full URL: stream URLs can carry tokens.
  const match = String(url || "").match(/^https?:\/\/([^/?#]+)/i);
  return match ? match[1] : "";
}

export function createPlayerScreenMethods31() {
  const {
    PlayerController,
    PlayerSettingsStore,
    t,
    escapeHtml,
    formatNextEpisodeAirDate,
    TrackingScrobbleService,
    buildStreamResumeIdentity
  } = internals;

  return {
    seekPlaybackSeconds(seconds, { preserveSkipIntroSuppression = false } = {}) {
      if (this.isLivePlayback()) return false;
      // A seek that did not come from the resume flow supersedes the timed
      // resume check: never yank playback back to the saved position after
      // the user (or Party sync) moved somewhere else.
      if (!this.resumeRestoreSeekActive) {
        this.cancelResumePositionVerification();
      }
      const currentSeconds = Number(this.getPlaybackCurrentSeconds());
      const targetSeconds = Number(seconds);
      if (Number.isFinite(targetSeconds) && targetSeconds <= 1) {
        // Rewound to the start: forget the last known-good position so a
        // later recovery cannot jump back to the old timestamp.
        this.lastStablePlaybackSeconds = 0;
      }
      if (Number.isFinite(currentSeconds) && Number.isFinite(targetSeconds) && targetSeconds < currentSeconds - 0.5) {
        this.resetNextEpisodeCardAfterBackwardSeek(targetSeconds);
      }
      if (!preserveSkipIntroSuppression) {
        this.clearSkipIntroSeekSuppression();
      }
      // Android resends the current player state to tracking add-ons after a seek.
      TrackingScrobbleService?.seeked?.(() => this.buildScrobbleContext());
      // A seek replaces the startup position a pending audio conversion would return to.
      this.startupPlaybackBaselineSeconds = null;
      if (PlayerController.webOsDtsAudioState) {
        PlayerController.webOsDtsAudioState.startPosition = null;
      }
      // Mark user-initiated seeks so the player can stay responsive while it settles.
      this.seekLoadingBaselineSeconds = this.getPlaybackCurrentSeconds();
      this.seekLoadingTargetSeconds = Number(seconds || 0);
      this.seekLoadingSettled = false;
      this.seekLoadingVisualComplete = false;
      this.seekLoadingProgressSeconds = null;
      this.seekLoadingProgressAt = 0;
      this.seekLoadingStartedAt = Date.now();
      this.seekLoading = true;
      this.updateLoadingVisibility();
      this.prepareBitmapSubtitleForSeek(this.seekLoadingTargetSeconds);
      this.prepareWebOsEmbeddedTextSubtitleForSeek(this.seekLoadingTargetSeconds);
      if (typeof PlayerController.seekToSeconds === "function") {
        const didSeek = Boolean(
          PlayerController.seekToSeconds(seconds, {
            exact: Boolean(this.isPartySynced?.()),
            paused: this.getPlaybackControlPaused?.() ?? Boolean(this.paused)
          })
        );
        if (!didSeek) {
          this.clearSeekLoading();
        } else {
          this.startSeekLoadingWatchdog();
        }
        return didSeek;
      }
      const video = PlayerController.video;
      if (!video) {
        this.clearSeekLoading();
        return false;
      }
      video.currentTime = Number(seconds || 0);
      return true;
    },
    finalizePendingPlaybackRestore(restore = this.pendingPlaybackRestore) {
      if (!restore || this.pendingPlaybackRestore !== restore) {
        return;
      }
      this.pendingPlaybackRestore = null;
      const currentSeconds = this.getPlaybackCurrentSeconds();
      this.logResumeDebug("restore finalized", { currentSeconds });
      this.startupPlaybackBaselineSeconds = Number.isFinite(currentSeconds) ? currentSeconds : null;
      this.startupPlaybackHasAdvanced = false;
      if (restore.paused) {
        PlayerController.pause();
        this.paused = true;
        return;
      }
      this.paused = false;
    },
    attemptPendingPlaybackRestore({ force = false } = {}) {
      const restore = this.pendingPlaybackRestore;
      if (!restore || this.isDirectConversionPositioning?.()) {
        return;
      }
      if (PlayerController.isLivePlaybackItemType?.() === true || this.isLivePlayback?.() === true) {
        this.finalizePendingPlaybackRestore(restore);
        return;
      }
      // While a native (AVPlay) or HTML5 seek is in flight the position clock
      // is optimistic: seekAvPlayTo() writes the requested target into
      // avplayCurrentTimeMs and emits a synchronous "timeupdate", which
      // re-enters this method. Judging the resume against that sample finalized
      // the restore on the very first attempt, before the server had confirmed
      // the jump, and playback then restarted from 0. The UI spinner
      // (seekLoading) is deliberately NOT part of this guard:
      // completeSeekLoadingIfReady() waits for this method to finalize the
      // restore, so blocking on it would stall the spinner until the seek
      // watchdog gives up.
      if (PlayerController.avplaySeekInFlight || PlayerController.video?.seeking) {
        return;
      }

      // The outgoing session still reports the saved position while the
      // replacement stream loads. Its events must not complete the restore.
      if (this.hdrAwaitingStreamStart === "pending-bootstrap" || PlayerController.playbackTeardownPendingToken) {
        return;
      }

      const durationSeconds = this.getPlaybackDurationSeconds();
      let requestedSeconds = Number(restore.timeSeconds || 0);
      if ((!Number.isFinite(requestedSeconds) || requestedSeconds <= 0) && Number(restore.progressPercent || 0) > 0) {
        const seededDuration = Number(restore.durationSeconds || 0);
        const effectiveDuration =
          Number.isFinite(durationSeconds) && durationSeconds > 0
            ? durationSeconds
            : Number.isFinite(seededDuration) && seededDuration > 0
              ? seededDuration
              : 0;
        if (effectiveDuration > 0) {
          requestedSeconds = (effectiveDuration * Math.max(0, Math.min(100, Number(restore.progressPercent || 0)))) / 100;
          restore.timeSeconds = requestedSeconds;
        }
      }
      if (!Number.isFinite(requestedSeconds) || requestedSeconds <= 0) {
        restore.attempts = Number(restore.attempts || 0) + 1;
        if (restore.attempts >= 8) {
          this.finalizePendingPlaybackRestore(restore);
        }
        return;
      }

      const targetSeconds =
        Number.isFinite(durationSeconds) && durationSeconds > 0
          ? Math.max(0, Math.min(requestedSeconds, Math.max(0, durationSeconds - 3)))
          : requestedSeconds;
      const currentSeconds = this.getPlaybackCurrentSeconds();
      const toleranceSeconds = Math.max(1.5, Math.min(8, targetSeconds * 0.03));

      if (Number.isFinite(currentSeconds) && currentSeconds >= Math.max(0, targetSeconds - toleranceSeconds)) {
        this.finalizePendingPlaybackRestore(restore);
        return;
      }

      // Tizen AVPlay applies the start position through the seekTo() callback,
      // while getCurrentTime() only reports the position once playback runs. A
      // firmware that keeps the clock at 0 until play, or a source that rejects
      // the seek (non-seekable file, redirect endpoint), would otherwise leave
      // this restore pending forever and the startup gate would never start
      // playback. Android also starts from the beginning when the item cannot
      // be seeked, so finish the restore when the native seek reports back.
      const avplaySeekActive = this.isTizenAvPlaySeekActive();
      if (
        avplaySeekActive &&
        Number(restore.attempts || 0) > 0 &&
        !PlayerController.avplaySeekInFlight &&
        Number(PlayerController.avplaySeekSettledAt || 0) >= Number(restore.lastAttemptAt || 0)
      ) {
        if (this.paused) {
          // The user paused while the native seek was pending: a failed seek
          // must not drop the resume position. Keep the target and re-issue it
          // when playback resumes.
          restore.lastAttemptAt = Math.max(Date.now(), Number(PlayerController.avplaySeekSettledAt || 0) + 1);
          return;
        }
        if (PlayerController.avplayLastSeekOutcome?.success === false && !restore.seekFailureLogged) {
          restore.seekFailureLogged = true;
          console.warn("Tizen AVPlay could not apply the resume position; starting from the current position", {
            targetSeconds: Math.round(targetSeconds * 100) / 100,
            outcome: { ...(PlayerController.avplayLastSeekOutcome || {}) }
          });
        }
        this.finalizePendingPlaybackRestore(restore);
        return;
      }

      const now = Date.now();
      if (!force && now - Number(restore.lastAttemptAt || 0) < 700) {
        return;
      }

      restore.timeSeconds = targetSeconds;
      restore.lastAttemptAt = now;
      restore.attempts = Number(restore.attempts || 0) + 1;

      this.resumeRestoreSeekActive = true;
      let didSeek = false;
      try {
        didSeek = this.seekPlaybackSeconds(targetSeconds);
      } finally {
        this.resumeRestoreSeekActive = false;
      }
      // Keep a timed check on the applied position: a source that ignores the
      // jump (typically no HTTP Range support) never reaches the target, and
      // the first position sample alone cannot tell that apart from success.
      this.startResumePositionVerification(targetSeconds);
      this.logResumeDebug("restore seek issued", {
        savedSeconds: requestedSeconds,
        appliedSeconds: targetSeconds,
        attempts: restore.attempts,
        didSeek: Boolean(didSeek)
      });
      if (!didSeek) {
        if (restore.attempts >= 8) {
          this.finalizePendingPlaybackRestore(restore);
        }
      } else if (avplaySeekActive && restore.attempts >= 8 && !PlayerController.avplaySeekInFlight) {
        // Do not keep the restore queued forever when the native seek never
        // reports back; playback must still start. A paused user keeps the
        // target: the resume re-issues it.
        if (!this.paused) {
          this.finalizePendingPlaybackRestore(restore);
        }
      }
    },
    startResumePositionVerification(targetSeconds) {
      if (!Number.isFinite(targetSeconds) || targetSeconds <= 0 || this.isLivePlayback?.()) {
        return;
      }
      const playRequestToken = Number(PlayerController.playRequestToken || 0);
      const existing = this.resumeSeekVerification;
      if (existing) {
        if (existing.playRequestToken === playRequestToken) {
          existing.targetSeconds = targetSeconds;
          return;
        }
        // Sync 1.9.3: una peticion de reproduccion nueva invalida la
        // verificacion de la sesion anterior; no debe re-buscar en el
        // reproductor actual.
        this.cancelResumePositionVerification();
      }
      const verification = { targetSeconds, retried: false, deferredRuns: 0, timer: null, playRequestToken };
      this.resumeSeekVerification = verification;
      verification.timer = setTimeout(() => this.runResumePositionVerification(verification), RESUME_VERIFY_DELAY_MS);
      this.logResumeDebug("restore verification scheduled", { appliedSeconds: targetSeconds });
    },
    cancelResumePositionVerification() {
      const verification = this.resumeSeekVerification;
      if (!verification) {
        return;
      }
      if (verification.timer) {
        clearTimeout(verification.timer);
      }
      verification.timer = null;
      this.resumeSeekVerification = null;
    },
    runResumePositionVerification(verification) {
      if (!verification || this.resumeSeekVerification !== verification) {
        return;
      }
      if (this.playerRouteActive === false || verification.playRequestToken !== Number(PlayerController.playRequestToken || 0)) {
        this.cancelResumePositionVerification();
        return;
      }
      verification.timer = null;
      if (this.isLivePlayback?.()) {
        this.cancelResumePositionVerification();
        return;
      }
      const reschedule = () => {
        verification.timer = setTimeout(() => this.runResumePositionVerification(verification), RESUME_VERIFY_DELAY_MS);
      };
      const seekStillPending = Boolean(PlayerController.avplaySeekInFlight || PlayerController.video?.seeking);
      const positionDeferred = Number(PlayerController.avplayDeferredSeekMs || 0) > 0;
      if ((seekStillPending || positionDeferred) && verification.deferredRuns < RESUME_VERIFY_MAX_DEFERRED_RUNS) {
        // The native jump (or the seek deferred until AVPlay is READY) has not
        // landed yet: judging now would spend the single retry on a seek that
        // is already on its way.
        verification.deferredRuns += 1;
        reschedule();
        return;
      }
      const targetSeconds = Number(verification.targetSeconds || 0);
      const currentSeconds = Number(this.getPlaybackCurrentSeconds() || 0);
      if (Number.isFinite(currentSeconds) && currentSeconds >= targetSeconds - RESUME_VERIFY_MIN_DISTANCE_SECONDS) {
        this.logResumeDebug("restore verified", { appliedSeconds: targetSeconds, currentSeconds });
        this.cancelResumePositionVerification();
        return;
      }
      if (!verification.retried) {
        verification.retried = true;
        this.logResumeDebug("restore position not reached; retrying once", { appliedSeconds: targetSeconds, currentSeconds });
        this.resumeRestoreSeekActive = true;
        try {
          this.seekPlaybackSeconds(targetSeconds);
        } finally {
          this.resumeRestoreSeekActive = false;
        }
        reschedule();
        return;
      }
      // Two checks below the target: this source cannot jump to the saved
      // position. Tell the user, stop the retry loop and keep playing from
      // where the source actually started.
      this.logResumeDebug("restore failed; source cannot resume", { appliedSeconds: targetSeconds, currentSeconds });
      this.cancelResumePositionVerification();
      if (this.pendingPlaybackRestore) {
        this.finalizePendingPlaybackRestore();
      }
      this.showAspectToast?.(t("player_resume_unsupported", {}, "This source can't resume playback"), 3200);
    },
    logResumeDebug(message, detail = {}) {
      if (globalThis.__NUVIO_DEBUG_TIZEN_AVPLAY__ !== true && globalThis.__NUVIO_DEBUG_ENGINEFS__ !== true) {
        return;
      }
      let key = "";
      try {
        key = buildStreamResumeIdentity(this.getCurrentStreamCandidate?.() || {});
      } catch (_) {
        key = "";
      }
      // URL-based sources embed the stream URL (and its tokens) inside the
      // identity: keep only its shape, never the locator itself.
      key = String(key).replace(/(?:https?|magnet):[^\s"',\]]+/gi, "[redacted-url]");
      console.info(`[resume] ${message}`, {
        key,
        host: resumePlaybackHost(this.activePlaybackUrl),
        usingAvPlay: PlayerController.isUsingAvPlay?.() === true,
        ...detail
      });
    },
    updateLoadingVisibility() {
      if (this.isBufferingForPauseOverlay()) this.dismissPauseOverlay();
      if (!this.loadingVisible && !this.isStartupErrorVisible() && !this.isExternalFrameMode()) {
        if (this.isStartupGateReleaseReady()) this.releaseStartupAudioGate();
        // Post-first-frame buffering can hide loading before the completion timer runs.
        if (PlayerController.startupPresentationAudioMuted && this.isStartupLogoDismissReady()) {
          PlayerController.setStartupPresentationAudioMuted(false);
        }
      }
      const overlay = this.uiRefs?.loadingOverlay;
      const bufferingSpinner = this.uiRefs?.bufferingSpinner;
      if (!overlay) {
        if (!this.loadingVisible) {
          if (this.isStartupGateReleaseReady()) {
            this.releaseStartupAudioGate();
          }
          this.clearBufferingSpinnerTimer();
        }
        this.renderSkipIntroButton();
        return;
      }
      if (this.isStartupErrorVisible()) {
        this.clearHdrTransitionBlackout?.();
        overlay.classList.add("hidden");
        bufferingSpinner?.classList.add("hidden");
        this.clearBufferingSpinnerTimer();
        this.renderSkipIntroButton();
        return;
      }
      const showStartupOverlay = this.isStartupLoadingVisible() && PlayerSettingsStore.get().loadingOverlayEnabled !== false;
      const showBufferingSpinner = this.isBufferingSpinnerVisible();
      const preserveProgressFocus = Boolean(
        showStartupOverlay &&
        this.controlsVisible &&
        this.stickyProgressFocus &&
        this.controlFocusZone === "progress" &&
        this.hasPresentedPlaybackFrame
      );
      const preserveHiddenSeekOverlay = Boolean(showStartupOverlay && !this.controlsVisible && this.isSeekOverlaySuppressingControls());
      const clearingBlackoutOnOverlayHide = Boolean(
        this.hasPresentedPlaybackFrame && !showStartupOverlay && this.hdrTransitionBlackoutActive
      );
      if (clearingBlackoutOnOverlayHide) {
        overlay.classList.add("playback-ready");
      }
      overlay.classList.toggle("hidden", !showStartupOverlay);
      if (clearingBlackoutOnOverlayHide) {
        this.clearHdrTransitionBlackout?.();
        setTimeout(() => overlay.classList.remove("playback-ready"), 250);
      }
      overlay.classList.remove("seek-only", "logo-only");
      bufferingSpinner?.classList.toggle("hidden", !showBufferingSpinner);
      if (!showStartupOverlay && this.loadingProgress != null) {
        this.loadingProgress = 1;
        this.setLoadingLogoFillTarget(1);
      }
      if (!showStartupOverlay && this.loadingTorrentStatus) {
        this.loadingTorrentStatus = "";
        this.syncLoadingOverlayStatus();
      }
      if (!this.loadingVisible && !this.seekLoading && !this.bufferingActive) {
        this.clearBufferingSpinnerTimer();
      }
      if (showStartupOverlay) {
        this.dismissPauseOverlay();
        if (!preserveProgressFocus && !preserveHiddenSeekOverlay && (this.seekOverlayVisible || this.seekPreviewSeconds != null)) {
          this.cancelSeekPreview({ commit: false });
        }
        if (!preserveProgressFocus && this.controlFocusZone === "progress") {
          this.stickyProgressFocus = false;
          this.autoHideControlsAfterSeek = false;
          this.controlFocusZone = "buttons";
        }
        this.renderControlButtons();
        if (preserveProgressFocus) {
          this.scheduleProgressBarRefocus();
        }
        if (preserveHiddenSeekOverlay) {
          this.renderSeekOverlay();
        }
      } else if (!showBufferingSpinner) {
        if (!this.loadingVisible && !this.bufferingActive) {
          this.clearBufferingSpinnerTimer();
        }
        if (this.isStartupGateReleaseReady()) {
          this.releaseStartupAudioGate();
        }
        if (this.paused) {
          this.schedulePauseOverlay();
        }
      }
      // Keep the Skip overlay in sync with loading/buffering transitions before
      // the D-pad focus graph is evaluated. Android removes the composable from
      // the focus graph as soon as it is no longer actually visible.
      this.renderSkipIntroButton();
      this.renderNextEpisodeCard();
    },
    renderNextEpisodeCard() {
      const card = this.uiRefs?.nextEpisodeCard;
      if (!card) {
        return;
      }

      this.ensureNextEpisodeStreamsPrefetch();
      const nextEpisode = this.resolveNextEpisodeInfo();
      const hidden = !this.isNextEpisodeCardVisible();

      card.classList.toggle("hidden", hidden);
      if (hidden) syncHtmlSubtitleClearance(this);
      if (hidden) {
        card.innerHTML = "";
        this.nextEpisodeCardRenderedKey = "";
        if (this.controlFocusZone === "nextEpisode") {
          this.controlFocusZone = this.controlsVisible && this.isSeekBarAvailable() ? "progress" : "buttons";
        }
        return;
      }

      // Android keeps the next-episode action as the default hidden-controls
      // focus target. Reconcile that state from the live focus zone on every
      // render so an older webOS DOM/focus transition cannot leave the card
      // visually selected while the player root still owns navigation.
      if (!this.controlsVisible && this.controlFocusZone !== "skipIntro" && this.controlFocusZone !== "nextEpisode") {
        this.stickyProgressFocus = false;
        this.autoHideControlsAfterSeek = false;
        this.controlFocusZone = "nextEpisode";
        this.resetControlsAutoHide();
      }

      const titleLine = [nextEpisode.episodeLabel, nextEpisode.episodeTitle].filter(Boolean).join(" • ");
      const statusText = nextEpisode.hasAired ? t("next_episode_play", {}, "Play") : t("next_episode_unaired", {}, "Unaired");
      const airDateText = nextEpisode.hasAired ? "" : formatNextEpisodeAirDate(nextEpisode.released);
      const progressText = this.nextEpisodeCardSearching
        ? t("next_episode_finding_source", {}, "Finding source…")
        : this.nextEpisodeCardSourceName && this.nextEpisodeCardCountdownSec != null
          ? t(
              "next_episode_playing_via",
              [this.nextEpisodeCardSourceName, this.nextEpisodeCardCountdownSec],
              `Playing via ${this.nextEpisodeCardSourceName} in ${this.nextEpisodeCardCountdownSec}s`
            )
          : airDateText;
      const thumb = this.episodes.find((entry) => String(entry?.id || "") === String(nextEpisode.videoId || ""))?.thumbnail || "";

      const renderKey = JSON.stringify([
        nextEpisode.videoId,
        titleLine,
        statusText,
        progressText,
        thumb,
        Boolean(nextEpisode.hasAired),
        Boolean(this.controlsVisible)
      ]);
      if (this.nextEpisodeCardRenderedKey !== renderKey || !card.querySelector(".player-next-episode-card-inner")) {
        card.innerHTML = `
            <div class="player-next-episode-card-inner focusable${nextEpisode.hasAired ? " is-playable" : ""}${!this.controlsVisible && this.controlFocusZone === "nextEpisode" ? " is-selected" : ""}" tabindex="-1" role="button" data-player-pointer-action="nextEpisode">
              <div class="player-next-episode-thumb-wrap">
                ${thumb ? `<img class="player-next-episode-thumb" src="${escapeHtml(thumb)}" alt="" aria-hidden="true" />` : `<div class="player-next-episode-thumb player-next-episode-thumb-fallback"></div>`}
                <div class="player-next-episode-thumb-shade"></div>
              </div>
              <div class="player-next-episode-copy">
                <div class="player-next-episode-kicker">${escapeHtml(t("next_episode_label", {}, "Next episode"))}</div>
                <div class="player-next-episode-title">${escapeHtml(titleLine || t("next_episode_label", {}, "Next episode"))}</div>
                ${progressText ? `<div class="player-next-episode-status">${escapeHtml(progressText)}</div>` : ""}
              </div>
              <div class="player-next-episode-pill${nextEpisode.hasAired ? " is-playable" : ""}">
                <span class="player-next-episode-pill-icon">&#9654;</span>
                <span class="player-next-episode-pill-text">${escapeHtml(statusText)}</span>
              </div>
            </div>
          `;
        this.nextEpisodeCardRenderedKey = renderKey;
      }
      this.syncNextEpisodeCardFocusState();
      syncHtmlSubtitleClearance(this);
    }
  };
}
