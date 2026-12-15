/* ProgramMatter landing page — small, dependency-free interactions. */
(function () {
  'use strict';

  /* ── Pipeline preview console ───────────────────────────────────────── */
  var STAGES = ['orchestrate', 'execute', 'tools', 'validate', 'human'];
  var STAGE_DATA = {
    orchestrate: {
      uri: 'pm://pipeline/stage/orchestrate',
      kind: 'pipeline.stage',
      contract: 'Goal → three stage contracts',
      mode: 'Decompose',
      operator: 'Planner / v4-pro',
    },
    execute: {
      uri: 'pm://pipeline/stage/execute',
      kind: 'pipeline.stage',
      contract: 'Plan → reviewed diff',
      mode: 'Patch',
      operator: 'Builder / v4.1-flash',
    },
    tools: {
      uri: 'pm://pipeline/stage/tools',
      kind: 'pipeline.stage',
      contract: 'Tool permissions: read, edit, run',
      mode: 'Invoke',
      operator: 'Bridge / local runtime',
    },
    validate: {
      uri: 'pm://pipeline/stage/validate',
      kind: 'pipeline.stage',
      contract: 'Output → acceptance verdict',
      mode: 'Accept',
      operator: 'Reviewer / v4-pro',
    },
    human: {
      uri: 'pm://pipeline/stage/human',
      kind: 'pipeline.gate',
      contract: 'Risk R2 → human approval',
      mode: 'Approve',
      operator: 'Human / release manager',
    },
  };
  var ROTATE_MS = 4200;

  var laneButtons = Array.prototype.slice.call(document.querySelectorAll('.lane[data-stage]'));
  var busDetail = document.getElementById('bus-detail');
  var busUri = document.getElementById('bus-uri');
  var busKind = document.getElementById('bus-kind');
  var busContract = document.getElementById('bus-contract');
  var busStageMode = document.getElementById('bus-stage-mode');
  var busOperator = document.getElementById('bus-operator');
  var busMode = document.getElementById('bus-mode');
  var busToggle = document.getElementById('bus-toggle');
  var prefersReduced = window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : { matches: false };

  var currentIndex = 0;
  var rotationPaused = !!prefersReduced.matches;
  var rotateTimer = null;

  function renderRotationState() {
    if (busMode) busMode.textContent = rotationPaused ? 'Paused' : 'Preview';
    if (busToggle) {
      busToggle.textContent = rotationPaused ? 'Play' : 'Pause';
      busToggle.setAttribute(
        'aria-label',
        rotationPaused ? 'Resume preview rotation' : 'Pause preview rotation'
      );
    }
  }

  function selectStage(stage, opts) {
    var options = opts || {};
    var index = STAGES.indexOf(stage);
    if (index === -1) return;
    currentIndex = index;
    var data = STAGE_DATA[stage];

    laneButtons.forEach(function (button) {
      var selected = button.getAttribute('data-stage') === stage;
      button.setAttribute('aria-selected', selected ? 'true' : 'false');
      button.tabIndex = selected ? 0 : -1;
    });

    if (busDetail) busDetail.setAttribute('aria-labelledby', 'lane-' + stage);
    if (busUri) busUri.textContent = data.uri;
    if (busKind) busKind.textContent = data.kind;
    if (busContract) busContract.textContent = data.contract;
    if (busStageMode) busStageMode.textContent = data.mode;
    if (busOperator) busOperator.textContent = data.operator;

    if (options.pause) {
      rotationPaused = true;
      renderRotationState();
      scheduleRotation();
    }
  }

  function stopRotation() {
    if (rotateTimer) {
      window.clearInterval(rotateTimer);
      rotateTimer = null;
    }
  }

  function scheduleRotation() {
    stopRotation();
    if (rotationPaused || laneButtons.length < 2) return;
    if (document.hidden) return;
    rotateTimer = window.setInterval(function () {
      var next = (currentIndex + 1) % STAGES.length;
      selectStage(STAGES[next], { pause: false });
    }, ROTATE_MS);
  }

  laneButtons.forEach(function (button, index) {
    button.addEventListener('click', function () {
      selectStage(button.getAttribute('data-stage'), { pause: true });
    });
    button.addEventListener('keydown', function (event) {
      var nextIndex = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % laneButtons.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + laneButtons.length) % laneButtons.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = laneButtons.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      var target = laneButtons[nextIndex];
      selectStage(target.getAttribute('data-stage'), { pause: true });
      target.focus();
    });
  });

  if (busToggle) {
    busToggle.addEventListener('click', function () {
      rotationPaused = !rotationPaused;
      renderRotationState();
      scheduleRotation();
    });
  }

  if (prefersReduced.addEventListener) {
    prefersReduced.addEventListener('change', function (event) {
      if (event.matches) {
        rotationPaused = true;
        renderRotationState();
        scheduleRotation();
      }
    });
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) stopRotation();
    else scheduleRotation();
  });

  renderRotationState();
  selectStage(STAGES[currentIndex], { pause: false });
  scheduleRotation();

  /* ── Code tabs ───────────────────────────────────────────────────────── */
  var codeTabs = Array.prototype.slice.call(document.querySelectorAll('[data-code-tab]'));
  var codePanes = Array.prototype.slice.call(document.querySelectorAll('.code-pane'));
  var copyButton = document.getElementById('copy-code');
  var copyStatus = document.getElementById('copy-status');
  var copyResetTimer = null;

  function setCopyLabel(label) {
    if (!copyButton) return;
    copyButton.textContent = label;
  }

  function clearCopyTimer() {
    if (copyResetTimer) {
      window.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
  }

  function setCopyState(copied) {
    if (copyButton) {
      if (copied) copyButton.setAttribute('data-copied', 'true');
      else copyButton.removeAttribute('data-copied');
    }
  }

  function selectCodeTab(name, focus) {
    codeTabs.forEach(function (tab) {
      var selected = tab.getAttribute('data-code-tab') === name;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.tabIndex = selected ? 0 : -1;
      if (selected && focus) tab.focus();
    });
    codePanes.forEach(function (pane) {
      pane.hidden = pane.id !== 'code-' + name;
    });
    clearCopyTimer();
    setCopyLabel('Copy');
    setCopyState(false);
    if (copyButton) copyButton.setAttribute('aria-label', 'Copy example');
    if (copyStatus) copyStatus.textContent = '';
  }

  codeTabs.forEach(function (tab, index) {
    tab.addEventListener('click', function () {
      selectCodeTab(tab.getAttribute('data-code-tab'), false);
    });
    tab.addEventListener('keydown', function (event) {
      var nextIndex = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % codeTabs.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + codeTabs.length) % codeTabs.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = codeTabs.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      var target = codeTabs[nextIndex];
      selectCodeTab(target.getAttribute('data-code-tab'), true);
    });
  });

  function fallbackCopy(text) {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (error) {
      ok = false;
    }
    document.body.removeChild(area);
    return ok;
  }

  function copyActiveCode() {
    var activePane = codePanes.filter(function (pane) {
      return !pane.hidden;
    })[0];
    var code = activePane ? activePane.querySelector('code') : null;
    if (!code) return;
    var text = code.textContent;
    var done = function () {
      clearCopyTimer();
      setCopyLabel('Copied');
      setCopyState(true);
      if (copyButton) copyButton.setAttribute('aria-label', 'Example copied');
      if (copyStatus) copyStatus.textContent = 'Example copied to clipboard';
      copyResetTimer = window.setTimeout(function () {
        setCopyLabel('Copy');
        setCopyState(false);
        if (copyButton) copyButton.setAttribute('aria-label', 'Copy example');
        if (copyStatus) copyStatus.textContent = '';
      }, 1600);
    };
    var fail = function () {
      if (fallbackCopy(text)) done();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fail);
    } else {
      fail();
    }
  }

  if (copyButton) {
    copyButton.addEventListener('click', copyActiveCode);
  }

  /* ── Mobile menu ─────────────────────────────────────────────────────── */
  var menuToggle = document.getElementById('menu-toggle');
  var mobileMenu = document.getElementById('mobile-menu');
  var header = document.querySelector('.site-header');

  var menuCloseTimer = null;

  function finishMenuClose() {
    if (!mobileMenu) return;
    mobileMenu.hidden = true;
    mobileMenu.removeAttribute('data-closing');
    menuCloseTimer = null;
  }

  function setMenu(open) {
    if (!menuToggle || !mobileMenu) return;
    if (menuCloseTimer) {
      window.clearTimeout(menuCloseTimer);
      menuCloseTimer = null;
    }
    mobileMenu.removeAttribute('data-closing');
    menuToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    menuToggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    if (open) {
      mobileMenu.hidden = false;
      var firstLink = mobileMenu.querySelector('a');
      if (firstLink) firstLink.focus();
      return;
    }
    if (mobileMenu.hidden || prefersReduced.matches) {
      finishMenuClose();
      return;
    }
    mobileMenu.setAttribute('data-closing', 'true');
    menuCloseTimer = window.setTimeout(finishMenuClose, 150);
  }

  if (menuToggle && mobileMenu) {
    menuToggle.addEventListener('click', function () {
      var open = menuToggle.getAttribute('aria-expanded') !== 'true';
      setMenu(open);
    });

    mobileMenu.addEventListener('click', function (event) {
      if (event.target && event.target.closest('a')) setMenu(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && menuToggle.getAttribute('aria-expanded') === 'true') {
        setMenu(false);
        menuToggle.focus();
      }
    });

    document.addEventListener('click', function (event) {
      if (menuToggle.getAttribute('aria-expanded') !== 'true') return;
      if (header && event.target instanceof Node && !header.contains(event.target)) {
        setMenu(false);
      }
    });

    window.addEventListener('resize', function () {
      if (window.innerWidth > 900) setMenu(false);
    });
  }
})();
