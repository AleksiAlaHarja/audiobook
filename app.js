var audio = document.getElementById('player');
var titleEl = document.getElementById('title');
var metaEl = document.getElementById('meta');
var timeEl = document.getElementById('time');
var progressBarEl = document.getElementById('progress-bar');
var volEl = document.getElementById('volume');
var chapterListEl = document.getElementById('chapter-list');

var manifest = { config: { rfid: {} }, albums: {} };
var currentAlbumKey = null;
var currentAlbum = null;
var currentChapters = [];
var tocItems = [];
var activeChapterIndex = -1;
var activeTrackIndex = 0;

var rfidBuffer = '';
var lastRfidId = null;
var isLoading = false;
var isCardPresent = false;
var loadTimer = null;
var loadedAppMtime = null;

// Äänenvoimakkuus (0–100 %)
var volumePercent = 70;
var VOL_STEP = 5;
var audioCtx = null;
var gainNode = null;
var sourceNode = null;

// Kelausasetukset: lineaarinen nopeuden kasvu
var SEEK_START_SPEED = 2;
var SEEK_ACCEL = 10;
var SEEK_MAX_SPEED = 300;
var SEEK_SNAP_THRESHOLD = 15;
var SEEK_SNAP_SECONDS = 5;
var SEEK_TICK_MS = 100;

var seekTimer = null;
var seekDir = 0;
var seekStartTime = 0;
var seekLastTick = 0;
var seekRawTime = 0;
var seekTargetTime = 0;
var seekWasPlaying = false;

audio.volume = volumePercent / 100;

function initAudioBoost() {
  if (audioCtx) return;
  try {
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioCtx = new AC();
    sourceNode = audioCtx.createMediaElementSource(audio);
    gainNode = audioCtx.createGain();
    sourceNode.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    applyVolume();
  } catch (e) {}
}

function applyVolume() {
  var clamped = Math.max(0, Math.min(100, volumePercent));
  volumePercent = clamped;
  audio.volume = clamped / 100;
  if (gainNode) {
    gainNode.gain.value = 1;
  }
  updateDisplay();
}

function changeVolume(delta) {
  volumePercent = Math.max(0, Math.min(100, volumePercent + delta));
  applyVolume();
}

function pad2(n) {
  return (n < 10 ? '0' : '') + n;
}

function formatTime(sec) {
  if (!isFinite(sec) || isNaN(sec)) return '--:--';
  var h = Math.floor(sec / 3600);
  var m = Math.floor((sec % 3600) / 60);
  var s = Math.floor(sec % 60);
  return (h > 0 ? pad2(h) + ':' : '') + pad2(m) + ':' + pad2(s);
}

function formatMetaHtml(meta) {
  if (!meta) return '';
  var rows = [];

  if (Object.prototype.toString.call(meta) === '[object Array]') {
    rows = meta;
  } else if (typeof meta === 'object') {
    var keys = [];
    for (var k in meta) {
      if (meta.hasOwnProperty(k) && /^row\s*\d+$/i.test(k)) {
        keys.push(k);
      }
    }
    keys.sort(function(a, b) {
      var na = parseInt(a.replace(/\D/g, ''), 10);
      var nb = parseInt(b.replace(/\D/g, ''), 10);
      return na - nb;
    });
    for (var i = 0; i < keys.length; i++) {
      rows.push(meta[keys[i]]);
    }
  }

  var html = '';
  for (var j = 0; j < rows.length; j++) {
    if (rows[j]) {
      html += '<div class="meta-row">' + rows[j] + '</div>';
    }
  }
  return html;
}

function updateDisplay() {
  if (!currentAlbum) {
    timeEl.textContent = '--:-- / --:--';
    if (progressBarEl) progressBarEl.style.width = '0%';
  } else {
    timeEl.textContent = formatTime(audio.currentTime) + ' / ' + formatTime(audio.duration);
    if (progressBarEl) {
      var pct = (isFinite(audio.duration) && audio.duration > 0)
        ? Math.max(0, Math.min(100, (audio.currentTime / audio.duration) * 100))
        : 0;
      progressBarEl.style.width = pct.toFixed(2) + '%';
    }
  }
  var icon = volumePercent === 0 ? '🔇' : '🔊';
  volEl.textContent = icon + ' ' + volumePercent + ' %';
}

function savePosition() {
  if (!currentAlbumKey || isLoading || !isFinite(audio.currentTime)) return;
  localStorage.setItem('pos_' + currentAlbumKey, String(audio.currentTime));
  localStorage.setItem('trk_' + currentAlbumKey, String(activeTrackIndex));
  localStorage.setItem('pos_rewound_' + currentAlbumKey, '0');
}

function cancelLoadTimer() {
  if (loadTimer !== null) {
    clearTimeout(loadTimer);
    loadTimer = null;
  }
}

function clampSeekTime(sec) {
  if (sec < 0) return 0;
  if (isFinite(audio.duration) && audio.duration > 0) {
    return Math.min(audio.duration - 1, sec);
  }
  return sec;
}

function renderSeekTime(rawSec, currentSpeed) {
  var snapped;
  if (currentSpeed >= SEEK_SNAP_THRESHOLD) {
    snapped = Math.round(rawSec / SEEK_SNAP_SECONDS) * SEEK_SNAP_SECONDS;
  } else {
    snapped = Math.round(rawSec);
  }
  seekTargetTime = clampSeekTime(snapped);

  timeEl.textContent = formatTime(seekTargetTime) + ' / ' + formatTime(audio.duration);
  if (progressBarEl && isFinite(audio.duration) && audio.duration > 0) {
    progressBarEl.className = '';
    var pct = Math.max(0, Math.min(100, (rawSec / audio.duration) * 100));
    progressBarEl.style.width = pct.toFixed(2) + '%';
  }
  updateActiveChapterByTime(seekTargetTime);
}

function startSeeking(dir) {
  if (!currentAlbum || seekDir === dir) return;

  var wasAlreadySeeking = (seekDir !== 0);
  if (!wasAlreadySeeking) {
    seekWasPlaying = !audio.paused;
    audio.pause();
    seekRawTime = audio.currentTime;
  } else if (seekTimer !== null) {
    clearInterval(seekTimer);
    seekTimer = null;
  }

  seekDir = dir;
  seekStartTime = Date.now();
  seekLastTick = seekStartTime;

  seekRawTime = clampSeekTime(Math.round(seekRawTime) + dir * 1);
  renderSeekTime(seekRawTime, SEEK_START_SPEED);

  seekTimer = setInterval(function() {
    var now = Date.now();
    var elapsedSec = (now - seekLastTick) / 1000;
    var holdSec = (now - seekStartTime) / 1000;
    seekLastTick = now;

    var currentSpeed = Math.min(SEEK_MAX_SPEED, SEEK_START_SPEED + holdSec * SEEK_ACCEL);
    seekRawTime = clampSeekTime(seekRawTime + seekDir * elapsedSec * currentSpeed);
    renderSeekTime(seekRawTime, currentSpeed);
  }, SEEK_TICK_MS);
}

function stopSeeking(allowResume) {
  if (seekTimer !== null) {
    clearInterval(seekTimer);
    seekTimer = null;
  }
  var shouldResume = allowResume && seekWasPlaying;
  if (seekDir !== 0 && currentAlbum) {
    audio.currentTime = seekTargetTime;
    if (progressBarEl && isFinite(audio.duration) && audio.duration > 0) {
      progressBarEl.className = 'snap-ease';
      var finalPct = Math.max(0, Math.min(100, (seekTargetTime / audio.duration) * 100));
      progressBarEl.style.width = finalPct.toFixed(2) + '%';
      setTimeout(function() {
        if (progressBarEl) progressBarEl.className = '';
      }, 220);
    }
    savePosition();
  }
  seekDir = 0;
  seekWasPlaying = false;

  if (shouldResume && currentAlbum) {
    initAudioBoost();
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    var playPromise = audio.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(function() {});
    }
  }
}

function resolveAlbumKey(idOrKey) {
  if (!idOrKey) return null;
  if (manifest.config && manifest.config.rfid && manifest.config.rfid[idOrKey]) {
    return manifest.config.rfid[idOrKey];
  }
  if (manifest.albums && manifest.albums[idOrKey]) {
    return idOrKey;
  }
  return null;
}

function renderChapters(tracks) {
  chapterListEl.innerHTML = '';
  tocItems = [];
  activeChapterIndex = -1;
  if (!tracks || tracks.length === 0) return;

  var itemIdx = 0;
  for (var t = 0; t < tracks.length; t++) {
    var trk = tracks[t];

    var row = document.createElement('div');
    row.className = 'chapter-item';
    row.id = 'chapter-' + itemIdx;
    row.innerHTML = '<span class="chapter-title">' + trk.title + '</span>';
    chapterListEl.appendChild(row);

    tocItems.push({
      type: 'track',
      trackIndex: t,
      time: 0
    });
    itemIdx++;

    if (trk.chapters && trk.chapters.length > 0) {
      for (var c = 0; c < trk.chapters.length; c++) {
        var ch = trk.chapters[c];
        var subRow = document.createElement('div');
        subRow.className = 'chapter-item sub-chapter-item';
        subRow.id = 'chapter-' + itemIdx;
        var timeText = formatTime(ch.time);
        subRow.innerHTML = '<span class="chapter-title">' + ch.title + '</span>' +
                           '<span class="chapter-time">' + timeText + '</span>';
        chapterListEl.appendChild(subRow);

        tocItems.push({
          type: 'chapter',
          trackIndex: t,
          time: ch.time
        });
        itemIdx++;
      }
    }
  }
}

function highlightChapter(index) {
  if (index === activeChapterIndex || index < 0 || index >= tocItems.length) return;
  if (activeChapterIndex >= 0) {
    var prev = document.getElementById('chapter-' + activeChapterIndex);
    if (prev) {
      prev.className = tocItems[activeChapterIndex].type === 'chapter'
        ? 'chapter-item sub-chapter-item'
        : 'chapter-item';
    }
  }
  activeChapterIndex = index;
  var curr = document.getElementById('chapter-' + activeChapterIndex);
  if (curr) {
    curr.className = (tocItems[activeChapterIndex].type === 'chapter'
      ? 'chapter-item sub-chapter-item active'
      : 'chapter-item active');
    if (curr.scrollIntoView) curr.scrollIntoView({ block: 'center' });
  }
}

function updateActiveChapterByTime(currentTime) {
  if (!currentAlbum || tocItems.length === 0) return;

  var bestIdx = -1;
  for (var i = 0; i < tocItems.length; i++) {
    var item = tocItems[i];
    if (item.trackIndex !== activeTrackIndex) continue;

    if (item.type === 'track' && bestIdx === -1) {
      bestIdx = i;
    } else if (item.type === 'chapter' && currentTime >= item.time) {
      bestIdx = i;
    }
  }
  if (bestIdx >= 0) {
    highlightChapter(bestIdx);
  }
}

function clearPlayer() {
  stopSeeking(false);
  savePosition();
  audio.pause();
  audio.removeAttribute('src');
  currentAlbumKey = null;
  currentAlbum = null;
  currentChapters = [];
  tocItems = [];
  activeChapterIndex = -1;
  titleEl.textContent = (manifest.config && manifest.config.fallback_title) || 'Aseta kortti lokeroon';
  metaEl.innerHTML = '';
  metaEl.scrollTop = 0;
  chapterListEl.innerHTML = '';
  updateDisplay();
}

function loadAlbum(albumKey, autoPlay) {
  var resolvedKey = resolveAlbumKey(albumKey);
  if (!resolvedKey || !manifest.albums[resolvedKey]) return;

  stopSeeking(false);
  var album = manifest.albums[resolvedKey];
  savePosition();
  isLoading = true;
  currentAlbumKey = resolvedKey;
  currentAlbum = album;
  titleEl.textContent = album.title;
  metaEl.innerHTML = formatMetaHtml(album.meta);
  metaEl.scrollTop = 0;

  currentChapters = album.tracks || [];
  renderChapters(currentChapters);

  var savedTrk = parseInt(localStorage.getItem('trk_' + resolvedKey) || '0', 10);
  activeTrackIndex = (savedTrk >= 0 && savedTrk < currentChapters.length) ? savedTrk : 0;
  playTrack(activeTrackIndex, true, undefined, Boolean(autoPlay));
}

function playTrack(idx, restoreTime, targetTime, autoPlay) {
  if (!currentChapters[idx]) return;
  activeTrackIndex = idx;
  audio.autoplay = false;
  audio.pause();
  audio.src = './' + currentChapters[idx].file;
  audio.load();
  audio.onloadedmetadata = function() {
    if (typeof targetTime === 'number' && isFinite(targetTime)) {
      audio.currentTime = targetTime;
    } else if (restoreTime) {
      var savedPos = parseFloat(localStorage.getItem('pos_' + currentAlbumKey) || '0');
      if (savedPos > 0 && isFinite(savedPos)) {
        var alreadyRewound = localStorage.getItem('pos_rewound_' + currentAlbumKey) === '1';
        if (!alreadyRewound) {
          var rewoundPos = Math.max(0, savedPos - 5);
          audio.currentTime = rewoundPos;
          localStorage.setItem('pos_' + currentAlbumKey, String(rewoundPos));
          localStorage.setItem('pos_rewound_' + currentAlbumKey, '1');
        } else {
          audio.currentTime = savedPos;
        }
      }
    }
    isLoading = false;
    updateActiveChapterByTime(audio.currentTime);
    updateDisplay();
    if (autoPlay) {
      initAudioBoost();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
      var playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(function() {});
      }
    } else {
      audio.pause();
    }
  };
}

function jumpChapter(dir) {
  if (!currentAlbum || tocItems.length === 0) return;
  var shouldPlay = !audio.paused;
  var targetIdx = activeChapterIndex + dir;
  if (targetIdx < 0) targetIdx = 0;
  if (targetIdx >= tocItems.length) targetIdx = tocItems.length - 1;

  var target = tocItems[targetIdx];
  if (target.trackIndex !== activeTrackIndex) {
    playTrack(target.trackIndex, false, target.time, shouldPlay);
  } else {
    audio.currentTime = target.time;
    highlightChapter(targetIdx);
    updateDisplay();
    savePosition();
  }
}

audio.addEventListener('timeupdate', function() {
  if (seekDir !== 0) return;
  updateDisplay();
  updateActiveChapterByTime(audio.currentTime);
  savePosition();
});

audio.addEventListener('ended', function() {
  if (currentAlbum && activeTrackIndex + 1 < currentChapters.length) {
    playTrack(activeTrackIndex + 1, false, 0, true);
  }
});

window.addEventListener('keydown', function(e) {
  var k = (manifest.config && manifest.config.keys) || {
    play: 'PageUp', stop: 'ArrowUp',
    rewind: 'Home', fast_forward: '+',
    volume_up: 'ArrowRight', volume_down: 'PageDown',
    prev_chapter: 'ArrowLeft', next_chapter: 'End',
    card_switch: 'F4'
  };

  if (e.key === k.card_switch) {
    e.preventDefault();
    if (e.repeat) return;
    cancelLoadTimer();
    isCardPresent = false;
    clearPlayer();
    return;
  }

  if (e.key === k.play) {
    e.preventDefault();
    if (currentAlbum) {
      initAudioBoost();
      if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
      var playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(function() {});
      }
    }
  } else if (e.key === k.stop) {
    e.preventDefault();
    if (currentAlbum) {
      stopSeeking(false);
      audio.pause();
      savePosition();
    }
  } else if (e.key === k.rewind) {
    e.preventDefault();
    if (!e.repeat) startSeeking(-1);
  } else if (e.key === k.fast_forward) {
    e.preventDefault();
    if (!e.repeat) startSeeking(1);
  } else if (e.key === k.volume_up) {
    e.preventDefault();
    changeVolume(VOL_STEP);
  } else if (e.key === k.volume_down) {
    e.preventDefault();
    changeVolume(-VOL_STEP);
  } else if (e.key === k.prev_chapter) {
    e.preventDefault();
    jumpChapter(-1);
  } else if (e.key === k.next_chapter) {
    e.preventDefault();
    jumpChapter(1);
  } else if (e.key === 'Enter' && rfidBuffer.length > 0) {
    e.preventDefault();
    lastRfidId = rfidBuffer;
    rfidBuffer = '';

    if (isCardPresent) {
      cancelLoadTimer();
      var targetKey = resolveAlbumKey(lastRfidId);
      if (targetKey && currentAlbumKey !== targetKey) {
        loadAlbum(targetKey, false);
      }
    }
  } else if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.altKey) {
    rfidBuffer += e.key;
  }
});

window.addEventListener('keyup', function(e) {
  var k = (manifest.config && manifest.config.keys) || {
    rewind: 'Home', fast_forward: '+', card_switch: 'F4'
  };

  if (e.key === k.rewind || e.key === k.fast_forward) {
    e.preventDefault();
    stopSeeking(true);
    return;
  }

  if (e.key === k.card_switch) {
    e.preventDefault();
    isCardPresent = true;
    cancelLoadTimer();

    loadTimer = setTimeout(function() {
      loadTimer = null;
      if (isCardPresent && lastRfidId) {
        var targetKey = resolveAlbumKey(lastRfidId);
        if (targetKey && currentAlbumKey !== targetKey) {
          loadAlbum(targetKey, false);
        }
      }
    }, 2000);
  }
});

window.addEventListener('blur', function() {
  stopSeeking(true);
});

function restoreAfterReload() {
  var savedAlbum = localStorage.getItem('reload_album');
  if (!savedAlbum) return;

  var savedVol = parseInt(localStorage.getItem('reload_vol') || '70', 10);
  var wasPlaying = localStorage.getItem('reload_playing') === '1';

  localStorage.removeItem('reload_album');
  localStorage.removeItem('reload_vol');
  localStorage.removeItem('reload_playing');

  volumePercent = isFinite(savedVol) ? savedVol : 70;
  applyVolume();
  isCardPresent = true;
  lastRfidId = savedAlbum;
  loadAlbum(savedAlbum, wasPlaying);
}

function fetchManifest(isFirstLoad) {
  var xhr = new XMLHttpRequest();
  var url = (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')
    ? './manifest.json?t=' + new Date().getTime()
    : './sync.php?t=' + new Date().getTime();

  xhr.open('GET', url, true);
  xhr.timeout = 2500;
  xhr.onreadystatechange = function() {
    if (xhr.readyState === 4 && xhr.status === 200) {
      try {
        var data = JSON.parse(xhr.responseText);

        if (loadedAppMtime !== null && data.app_mtime && data.app_mtime !== loadedAppMtime) {
          if (currentAlbumKey) {
            savePosition();
            localStorage.setItem('reload_album', currentAlbumKey);
            localStorage.setItem('reload_vol', String(volumePercent));
            localStorage.setItem('reload_playing', audio.paused ? '0' : '1');
          }
          window.location.reload(true);
          return;
        }

        if (data.app_mtime) loadedAppMtime = data.app_mtime;
        manifest = data;

        if (!currentAlbum && manifest.config && manifest.config.fallback_title) {
          titleEl.textContent = manifest.config.fallback_title;
        }

        if (isFirstLoad) {
          restoreAfterReload();
        }
      } catch (err) {}
    }
  };
  xhr.send();
}

fetchManifest(true);
setInterval(function() { fetchManifest(false); }, 5000);