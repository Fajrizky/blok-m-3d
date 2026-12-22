/* a11y.js: keyboard control bar for the 3D map. Loaded after the app bundle. */
(function () {
  'use strict';

  var LABELS = {
    id: {
      fallbackTitle: "Peta 3D tidak dapat dimuat",
      fallbackBody: "Browser ini tidak mendukung WebGL atau aset peta 3D gagal dimuat. Semua konten tetap tersedia sebagai halaman biasa:",
      fallbackReload: "Muat ulang",
      footer:
        "Kelurahan Melawai · Blok M 3D. Data peta © kontributor OpenStreetMap (ODbL). Konsep visual: Chartogne-Taillet, mesin 3D: Immersive Garden.",
      nav: 'Navigasi keyboard',
      menu: 'Buka menu',
      sound: 'Suara',
      soundOn: 'Suara aktif',
      soundOff: 'Suara mati',
      pause: 'Jeda animasi',
      resume: 'Lanjutkan animasi',
      map: 'Peta',
      places: 'Daftar tempat',
      history: 'Sejarah',
      contact: 'Kontak',
      legal: 'Informasi hukum',
      canvas:
        'Peta 3D interaktif Kelurahan Melawai dan Blok M, Jakarta Selatan. Gunakan tautan navigasi keyboard untuk menjelajah.',
    },
    en: {
      fallbackTitle: "The 3D map could not load",
      fallbackBody: "This browser does not support WebGL, or the 3D map assets failed to load. All content is still available as regular pages:",
      fallbackReload: "Reload",
      footer:
        "Kelurahan Melawai · Blok M 3D. Map data © OpenStreetMap contributors (ODbL). Visual concept: Chartogne-Taillet, 3D engine: Immersive Garden.",
      nav: 'Keyboard navigation',
      menu: 'Open menu',
      sound: 'Sound',
      soundOn: 'Sound on',
      soundOff: 'Sound muted',
      pause: 'Pause animation',
      resume: 'Resume animation',
      map: 'Map',
      places: 'Places list',
      history: 'History',
      contact: 'Contact',
      legal: 'Legal information',
      canvas:
        'Interactive 3D map of Kelurahan Melawai and Blok M, South Jakarta. Use the keyboard navigation links to explore.',
    },
    fr: {
      fallbackTitle: "La carte 3D n'a pas pu se charger",
      fallbackBody: "Ce navigateur ne prend pas en charge WebGL, ou les ressources de la carte 3D n'ont pas pu être chargées. Tout le contenu reste disponible en pages classiques :",
      fallbackReload: "Recharger",
      footer:
        "Kelurahan Melawai · Blok M 3D. Données cartographiques © contributeurs OpenStreetMap (ODbL). Concept visuel : Chartogne-Taillet, moteur 3D : Immersive Garden.",
      nav: 'Navigation clavier',
      menu: 'Ouvrir le menu',
      sound: 'Son',
      soundOn: 'Son activé',
      soundOff: 'Son coupé',
      pause: "Mettre l'animation en pause",
      resume: "Reprendre l'animation",
      map: 'Carte',
      places: 'Liste des lieux',
      history: 'Histoire',
      contact: 'Contact',
      legal: 'Informations légales',
      canvas:
        'Carte 3D interactive du Kelurahan Melawai et de Blok M, Jakarta Sud. Utilisez les liens de navigation clavier pour explorer.',
    },
    jp: {
      fallbackTitle: "3Dマップを読み込めませんでした",
      fallbackBody: "このブラウザは WebGL に対応していないか、3Dマップの読み込みに失敗しました。すべてのコンテンツは通常のページとして利用できます:",
      fallbackReload: "再読み込み",
      footer:
        "ケルラハン・メラワイ · ブロックM 3D。地図データ © OpenStreetMap コントリビューター（ODbL）。ビジュアルコンセプト：Chartogne-Taillet、3Dエンジン：Immersive Garden。",
      nav: 'キーボード操作',
      menu: 'メニューを開く',
      sound: 'サウンド',
      soundOn: 'サウンド オン',
      soundOff: 'サウンド オフ',
      pause: 'アニメーションを一時停止',
      resume: 'アニメーションを再開',
      map: '地図',
      places: '場所一覧',
      history: '歴史',
      contact: 'お問合せ',
      legal: '法的情報',
      canvas:
        'ケルラハン・メラワイとブロックMのインタラクティブ3Dマップ。キーボードのナビゲーションリンクで探索できます。',
    },
  };

  function locale() {
    var m = location.pathname.match(/^\/(fr|en|jp|id)(\/|$)/);
    return m ? m[1] : 'en';
  }

  function vueRoot() {
    var el = document.querySelector('#app');
    return el && el.__vue__ ? el.__vue__ : null;
  }

  function sounds() {
    try {
      var v = window.experience.world.villages;
      var cur = v.current || v.merfy || v.avize;
      return cur && cur.navigation && cur.navigation.sounds;
    } catch (e) {
      return null;
    }
  }

  var paused = false;
  var autoPaused = false;
  var bar = null;
  var bootTime = Date.now();
  var fallbackShown = false;

  function hasWebGL() {
    try {
      var c = document.createElement('canvas');
      return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl') || c.getContext('experimental-webgl')));
    } catch (e) {
      return false;
    }
  }

  function showFallback() {
    if (fallbackShown || !document.body) return;
    fallbackShown = true;
    var L = LABELS[locale()] || LABELS.en;
    var loc = locale();
    var panel = document.createElement('div');
    panel.className = 'a11y-fallback';
    panel.setAttribute('role', 'alert');
    panel.innerHTML =
      '<h2 class="a11y-fallback-title"></h2>' +
      '<p class="a11y-fallback-body"></p>' +
      '<nav class="a11y-fallback-links" aria-label="">' +
      '<a data-l="history"></a><a data-l="places"></a><a data-l="contact"></a><a data-l="legal"></a>' +
      '</nav>' +
      '<button type="button" class="a11y-fallback-reload"></button>';
    panel.querySelector('.a11y-fallback-title').textContent = L.fallbackTitle;
    panel.querySelector('.a11y-fallback-body').textContent = L.fallbackBody;
    panel.querySelector('.a11y-fallback-links').setAttribute('aria-label', L.nav);
    var links = {
      history: ['/' + loc + '/history', L.history],
      places: ['/' + loc + '/vin/blok-m-square', L.places],
      contact: ['/' + loc + '/contact', L.contact],
      legal: ['/' + loc + '/legal-notice', L.legal],
    };
    Object.keys(links).forEach(function (k) {
      var el = panel.querySelector('[data-l="' + k + '"]');
      el.setAttribute('href', links[k][0]);
      el.textContent = links[k][1];
    });
    var btn = panel.querySelector('.a11y-fallback-reload');
    btn.textContent = L.fallbackReload;
    btn.addEventListener('click', function () {
      location.reload();
    });
    document.body.appendChild(panel);
  }


  function reduceMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function ensureBar() {
    if (bar || !document.body) return;
    bar = document.createElement('nav');
    bar.className = 'a11y-bar';
    bar.setAttribute('aria-label', '');
    bar.innerHTML =
      '<button type="button" class="a11y-item" data-a="menu"></button>' +
      '<button type="button" class="a11y-item" data-a="sound" aria-pressed="false"></button>' +
      '<button type="button" class="a11y-item" data-a="pause" aria-pressed="false"></button>' +
      '<a class="a11y-item" data-l="map"></a>' +
      '<a class="a11y-item" data-l="places"></a>' +
      '<a class="a11y-item" data-l="history"></a>' +
      '<a class="a11y-item" data-l="contact"></a>' +
      '<a class="a11y-item" data-l="legal"></a>';
    document.body.insertBefore(bar, document.body.firstChild);

    bar.addEventListener('click', function (ev) {
      var btn = ev.target.closest ? ev.target.closest('button') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-a');
      if (action === 'menu') {
        var vm = vueRoot();
        if (vm) vm.menuOpened = true;
        try {
          if (window.experience && typeof window.experience.trigger === 'function') window.experience.trigger('goMenu');
        } catch (e) {}
      } else if (action === 'sound') {
        var snd = sounds();
        if (snd && typeof snd.toggle === 'function') {
          snd.toggle(true);
          update();
        }
      } else if (action === 'pause') {
        var exp = window.experience;
        if (!exp || !exp.time) return;
        try {
          if (!paused) {
            exp.time.stop();
            paused = true;
          } else {
            exp.time.tick();
            paused = false;
          }
          update();
        } catch (e) {}
      }
    });
  }

  function update() {
    ensureBar();
    if (!bar) return;
    var L = LABELS[locale()] || LABELS.en;
    var loc = locale();
    var hasExp = !!window.experience;

    bar.setAttribute('aria-label', L.nav);
    var q = function (sel) {
      return bar.querySelector(sel);
    };
    var btnMenu = q('[data-a="menu"]');
    var btnSound = q('[data-a="sound"]');
    var btnPause = q('[data-a="pause"]');

    btnMenu.textContent = L.menu;

    var snd = sounds();
    var isMuted = snd ? !!snd.muted : null;
    if (isMuted === null) {
      try {
        isMuted = !!window.localStorage.getItem('muted');
      } catch (e) {
        isMuted = false;
      }
    }
    btnSound.hidden = !hasExp;
    btnSound.textContent = L.sound;
    btnSound.setAttribute('aria-pressed', String(!!isMuted));
    btnSound.setAttribute('aria-label', isMuted ? L.soundOff : L.soundOn);

    btnPause.hidden = !hasExp;
    btnPause.textContent = paused ? L.resume : L.pause;
    btnPause.setAttribute('aria-pressed', String(paused));

    var links = {
      map: ['/' + loc, L.map],
      places: ['/' + loc + '/vin/blok-m-square', L.places],
      history: ['/' + loc + '/history', L.history],
      contact: ['/' + loc + '/contact', L.contact],
      legal: ['/' + loc + '/legal-notice', L.legal],
    };
    Object.keys(links).forEach(function (k) {
      var a = q('[data-l="' + k + '"]');
      if (!a) return;
      a.setAttribute('href', links[k][0]);
      a.textContent = links[k][1];
    });

    // Reduced motion: stop looping media, mute ambient sound and freeze the scene once it reaches free mode
    if (reduceMotion()) {
      var vids = document.querySelectorAll('video');
      for (var vi = 0; vi < vids.length; vi++) {
        var v = vids[vi];
        if (!v.getAttribute('data-a11y-reduced')) {
          v.setAttribute('data-a11y-reduced', '1');
          v.autoplay = false;
          v.removeAttribute('autoplay');
          v.loop = false;
          v.removeAttribute('loop');
          try {
            v.pause();
          } catch (e) {}
          v.controls = true;
        }
      }
      if (hasExp && !autoPaused && !paused) {
        try {
          var cur = window.experience.world.villages.current;
          if (cur && cur.navigation && cur.navigation.mode === 'free') {
            window.experience.time.stop();
            paused = true;
            autoPaused = true;
            var sndR = sounds();
            if (sndR && !sndR.muted) sndR.mute();
          }
        } catch (e) {}
      }
    }

    // Error state: no WebGL support, or Home still has no experience after 20s
    if (!fallbackShown) {
      if (!hasWebGL()) showFallback();
      else if (!window.experience && Date.now() - bootTime > 20000 && /^\/(fr|en|jp|id)\/?$/.test(location.pathname)) showFallback();
    }

    // Footer landmark: reuse the real footer when the page has one, otherwise add a screen-reader footer
    var realFooter = document.querySelector('footer.footer');
    var siteFooter = document.getElementById('site-footer');
    if (realFooter) {
      if (siteFooter) siteFooter.parentNode.removeChild(siteFooter);
    } else if (!siteFooter) {
      siteFooter = document.createElement('footer');
      siteFooter.id = 'site-footer';
      siteFooter.className = 'sr-only';
      siteFooter.textContent = L.footer;
      document.body.appendChild(siteFooter);
    } else {
      siteFooter.textContent = L.footer;
    }

    // Canvas: accessible name + fallback text for screen readers
    var c = document.querySelector('.scene canvas');
    if (c) {
      if (!c.getAttribute('role')) c.setAttribute('role', 'img');
      if (!c.getAttribute('aria-label')) c.setAttribute('aria-label', L.canvas);
      if (c.textContent.indexOf(L.canvas) === -1) c.textContent = L.canvas;
    }
  }

  // Keyboard pause button state must follow the scene's lifecycle.
  function boot() {
    update();
    setInterval(update, 700);
    window.addEventListener('popstate', update);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
