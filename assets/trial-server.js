
/* «أنيس القلب» — النسخة التجريبية الكاملة.
   The full app UI runs as built; the calls that used to go to the
   app server are answered here: personal data is kept in this
   browser's storage on the device, and public sources (Quran text,
   tafsir, radios, hadith, cities, mosques, gold) are fetched
   directly from their original public APIs when there is a
   connection. Community boards and wird groups work on this device
   in the trial; the sourced-question section returns the retrieved
   ayahs. Limits are stated small in «عن التطبيق». */
(function () {
  "use strict";
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  var STORE_KEY = "anees-alqalb-trial-v1";
  var memoryStore = null;

  function defaultState() {
    return {
      settings: {
        cityName: "الرياض",
        country: "المملكة العربية السعودية",
        latitude: 24.7136,
        longitude: 46.6753,
        timezone: "Asia/Riyadh",
        method: "makkah",
        madhab: 1,
        reciter: "ar.husary",
        theme: "light",
        fontScale: 1,
      },
      bookmarks: [],
      lastRead: null,
      tasbih: { phrase: "سبحان الله", count: 0, total: 0, target: 33 },
      learnedNames: [],
      prayerLog: [],
      adhkarDone: [],
      ext: "{}",
      duaPosts: [],
      tadabburPosts: [],
      wirdGroups: {},
      sharedRooms: {},
      nextId: 1,
    };
  }
  var state = null;
  function loadState() {
    if (state) return state;
    try {
      var raw = window.localStorage.getItem(STORE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          state = Object.assign(defaultState(), parsed);
          state.settings = Object.assign(defaultState().settings, parsed.settings || {});
          return state;
        }
      }
    } catch (e) { /* storage unavailable: fall through to memory */ }
    if (memoryStore) { state = memoryStore; return state; }
    state = defaultState();
    return state;
  }
  function saveState() {
    memoryStore = state;
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(state));
    } catch (e) { /* quota or blocked storage: keep working in memory */ }
  }

  /* ---------- helpers ---------- */
  function plainSurahName(value, keepPrefix) {
    var plain = String(value || "")
      .replace(/[ً-ٰٟۖ-ۭـ]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    return keepPrefix ? plain : plain.replace(/^سورة\s+/, "");
  }
  function cleanText(v) {
    return String(v == null ? "" : v)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
      .replace(/[\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g, "")
      .trim();
  }
  function hasContactInfo(value) {
    var latin = String(value).replace(/[٠-٩۰-۹]/g, function (d) {
      return String("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹".indexOf(d) % 10);
    });
    return /https?:|www\.|@/.test(latin) ||
      /\b[\w-]+\.(com|net|org|io|me|sa|ly|link|site|online|app|info|xyz)\b/i.test(latin) ||
      /\+?\d[\d\s-]{6,}\d/.test(latin);
  }
  var jsonCache = {};
  function fetchJson(url, timeoutMs) {
    if (jsonCache[url]) return jsonCache[url];
    var attempt = async function () {
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 20000) : 0;
      try {
        var res = await origFetch(url, ctrl ? { signal: ctrl.signal } : undefined);
        if (!res.ok) throw new Error("HTTP " + res.status);
        return await res.json();
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    var p = (async function () {
      try {
        return await attempt();
      } catch (e) {
        /* One retry for a dropped connection; an HTTP answer (even
           404) is a real answer and is not retried. */
        if (e && /^HTTP \d+$/.test(e.message || "")) throw e;
        await new Promise(function (r) { setTimeout(r, 700); });
        return attempt();
      }
    })();
    jsonCache[url] = p;
    p.catch(function () { delete jsonCache[url]; });
    return p;
  }
  function distanceBearing(lat1, lon1, lat2, lon2) {
    var rad = function (d) { return (d * Math.PI) / 180; };
    var dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    var distanceKm = 2 * 6371 * Math.asin(Math.sqrt(a));
    var y = Math.sin(dLon) * Math.cos(rad(lat2));
    var x = Math.cos(rad(lat1)) * Math.sin(rad(lat2)) -
      Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(dLon);
    var bearing = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    return { distanceKm: distanceKm, bearing: bearing };
  }
  var EVERYAYAH = {
    "ar.mohamedtablawi": "Mohammad_al_Tablaway_128kbps",
    "ar.mahmoudalialbanna": "Mahmoud_Ali_Al_Banna_32kbps",
    "ar.mustafaismail": "Mustafa_Ismail_48kbps",
    "ar.abdullahawadaljuhani": "Abdullaah_3awwaad_Al-Juhaynee_128kbps",
    "ar.yasseraldossari": "Yasser_Ad-Dussary_128kbps",
    "ar.salahalbudair": "Salah_Al_Budair_128kbps",
    "ar.nasseralqatami": "Nasser_Alqatami_128kbps",
    "ar.faresabbad": "Fares_Abbad_64kbps",
    "ar.abdulbasitmujawwad": "Abdul_Basit_Mujawwad_128kbps",
  };

  /* ---------- actions ---------- */

  function sharedSnapshot(room, deviceKey) {
    return {
      code: room.code, kind: room.kind, title: room.title,
      stateJson: JSON.stringify(room.state), version: room.version,
      updatedAt: room.updatedAt, expiresAt: room.expiresAt,
      members: room.members.map(function (m) {
        return { id: m.id, name: m.name, role: m.role,
          contribution: m.contribution,
          mine: m.key === String(deviceKey || ""),
          lastSeenAt: m.lastSeenAt };
      }),
    };
  }

  var actions = {
    getState: function (args) {
      var s = loadState();
      var since = String(args.since || "0000-01-01");
      return {
        settings: s.settings,
        bookmarks: s.bookmarks.slice().sort(function (a, b) { return b.id - a.id; }),
        lastRead: s.lastRead,
        tasbih: s.tasbih,
        learnedNames: s.learnedNames.slice().sort(function (a, b) { return a - b; }),
        prayerLog: s.prayerLog.filter(function (r) { return r.date >= since; }),
        adhkarDone: s.adhkarDone.filter(function (r) { return r.date >= since; }),
        ext: s.ext || "{}",
      };
    },
    saveSettings: function (args) {
      var s = loadState();
      var next = Object.assign({}, s.settings);
      ["cityName", "country", "latitude", "longitude", "timezone", "method",
       "madhab", "reciter", "theme", "fontScale"].forEach(function (k) {
        if (args[k] !== undefined) next[k] = args[k];
      });
      s.settings = next;
      saveState();
      return { settings: next };
    },
    searchCities: async function (args) {
      try {
        var data = await fetchJson(
          "https://geocoding-api.open-meteo.com/v1/search?name=" +
            encodeURIComponent(args.query) + "&count=8&language=ar&format=json", 15000);
        var cities = (Array.isArray(data.results) ? data.results : []).map(function (r) {
          return {
            name: String(r.name || "").trim().slice(0, 80),
            country: String(r.country || "").trim().slice(0, 80),
            admin1: String(r.admin1 || "").trim().slice(0, 80),
            latitude: Number(r.latitude),
            longitude: Number(r.longitude),
            timezone: String(r.timezone || ""),
          };
        }).filter(function (c) {
          return c.name && isFinite(c.latitude) && isFinite(c.longitude) && c.timezone;
        }).slice(0, 8);
        return { cities: cities, error: cities.length ? null : "لم نجد مدينة بهذا الاسم؛ جرّب اسماً آخر أو اكتبه بالإنجليزية." };
      } catch (e) {
        return { cities: [], error: "تعذّر البحث عن المدن الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    getSurahs: async function () {
      try {
        var data = await fetchJson("https://api.alquran.cloud/v1/surah");
        var surahs = (data.data || []).map(function (x) {
          return {
            number: Number(x.number), name: String(x.name || ""),
            englishName: String(x.englishName || ""),
            revelationType: String(x.revelationType || ""),
            numberOfAyahs: Number(x.numberOfAyahs || 0),
          };
        });
        return { surahs: surahs, error: surahs.length ? null : "لم تصل قائمة السور." };
      } catch (e) {
        return { surahs: [], error: "تعذّر تحميل المصحف الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    getSurah: async function (args) {
      try {
        var pair = await Promise.all([
          fetchJson("https://api.alquran.cloud/v1/surah/" + args.number + "/quran-uthmani"),
          fetchJson("https://api.alquran.cloud/v1/surah/" + args.number + "/" +
            encodeURIComponent(args.reciter)).catch(function () { return { data: null }; }),
        ]);
        var text = pair[0].data, audioData = pair[1];
        if (!text) return { surah: null, error: "لم تصل السورة." };
        var audioByNumber = {};
        ((audioData.data && audioData.data.ayahs) || []).forEach(function (a) {
          audioByNumber[Number(a.number)] = String(a.audio || "");
        });
        var folder = (args.reciter === "ar.mustafaismail" && args.number >= 3 && args.number <= 45)
          ? undefined : EVERYAYAH[args.reciter];
        var ayahs = (text.ayahs || []).map(function (a) {
          var audio = audioByNumber[Number(a.number)];
          if (!audio || audio.indexOf("https://") !== 0) {
            audio = folder
              ? "https://everyayah.com/data/" + folder + "/" +
                String(args.number).padStart(3, "0") +
                String(Number(a.numberInSurah)).padStart(3, "0") + ".mp3"
              : null;
          }
          return {
            number: Number(a.number), numberInSurah: Number(a.numberInSurah),
            text: String(a.text || ""), page: Number(a.page || 0),
            juz: Number(a.juz || 0), audio: audio,
          };
        });
        var surahAudio = audioData.data && typeof audioData.data.audio === "string" &&
          audioData.data.audio.indexOf("https://") === 0 ? audioData.data.audio : null;
        return {
          surah: {
            number: Number(text.number), name: String(text.name || ""),
            englishName: String(text.englishName || ""),
            revelationType: String(text.revelationType || ""),
            numberOfAyahs: Number(text.numberOfAyahs || ayahs.length),
            surahAudio: surahAudio, ayahs: ayahs,
          },
          error: null,
        };
      } catch (e) {
        return { surah: null, error: "تعذّر تحميل السورة الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    toggleBookmark: function (args) {
      var s = loadState();
      var i = s.bookmarks.findIndex(function (b) {
        return b.surah === args.surah && b.ayah === args.ayah;
      });
      if (i >= 0) {
        s.bookmarks.splice(i, 1);
        saveState();
        return { bookmarked: false };
      }
      s.bookmarks.push({ id: s.nextId++, surah: args.surah, ayah: args.ayah, label: String(args.label || "").slice(0, 80) });
      saveState();
      return { bookmarked: true };
    },
    setLastRead: function (args) {
      var s = loadState();
      s.lastRead = { surah: args.surah, ayah: args.ayah, surahName: String(args.surahName || "").slice(0, 80) };
      saveState();
      return { ok: true };
    },
    saveTasbih: function (args) {
      var s = loadState();
      s.tasbih = { phrase: String(args.phrase || "سبحان الله").slice(0, 60),
        count: Number(args.count) || 0, total: Number(args.total) || 0,
        target: Number(args.target) || 33 };
      saveState();
      return { ok: true };
    },
    toggleLearnedName: function (args) {
      var s = loadState();
      var i = s.learnedNames.indexOf(args.n);
      if (i >= 0) { s.learnedNames.splice(i, 1); saveState(); return { learned: false }; }
      s.learnedNames.push(args.n);
      saveState();
      return { learned: true };
    },
    togglePrayer: function (args) {
      var s = loadState();
      var i = s.prayerLog.findIndex(function (r) {
        return r.date === args.date && r.prayer === args.prayer;
      });
      if (i >= 0) { s.prayerLog.splice(i, 1); saveState(); return { done: false }; }
      s.prayerLog.push({ date: args.date, prayer: args.prayer });
      saveState();
      return { done: true };
    },
    setAdhkarDone: function (args) {
      var s = loadState();
      var i = s.adhkarDone.findIndex(function (r) {
        return r.date === args.date && r.category === args.category;
      });
      if (args.done && i < 0) s.adhkarDone.push({ date: args.date, category: args.category });
      if (!args.done && i >= 0) s.adhkarDone.splice(i, 1);
      saveState();
      return { ok: true };
    },
    importHistory: function (args) {
      var s = loadState();
      (args.bookmarks || []).forEach(function (b) {
        if (!s.bookmarks.some(function (x) { return x.surah === b.surah && x.ayah === b.ayah; })) {
          s.bookmarks.push({ id: s.nextId++, surah: b.surah, ayah: b.ayah, label: String(b.label || "").slice(0, 80) });
        }
      });
      (args.learnedNames || []).forEach(function (n) {
        if (s.learnedNames.indexOf(n) < 0) s.learnedNames.push(n);
      });
      (args.prayerLog || []).forEach(function (r) {
        if (!s.prayerLog.some(function (x) { return x.date === r.date && x.prayer === r.prayer; })) {
          s.prayerLog.push({ date: r.date, prayer: r.prayer });
        }
      });
      (args.adhkarDone || []).forEach(function (r) {
        if (!s.adhkarDone.some(function (x) { return x.date === r.date && x.category === r.category; })) {
          s.adhkarDone.push({ date: r.date, category: r.category });
        }
      });
      saveState();
      return { ok: true };
    },
    setExt: function (args) {
      var s = loadState();
      var parsed = JSON.parse(String(args.data || "{}"));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("invalid ext state");
      }
      s.ext = String(args.data);
      saveState();
      return { ok: true };
    },
    getTafsir: async function (args) {
      try {
        var edition = args.edition || "ar.muyassar";
        var data = await fetchJson("https://api.alquran.cloud/v1/surah/" + args.number + "/" + edition);
        var ayahs = ((data.data && data.data.ayahs) || []).map(function (a) {
          return { numberInSurah: Number(a.numberInSurah), text: String(a.text || "") };
        });
        return { ayahs: ayahs, error: ayahs.length ? null : "لم يصل التفسير." };
      } catch (e) {
        return { ayahs: [], error: "تعذّر تحميل التفسير الآن، تحقق من الاتصال." };
      }
    },
    getRadios: async function () {
      try {
        var data = await fetchJson("https://www.mp3quran.net/api/v3/radios?language=ar");
        var dead = ["/radio/muftah_alsaltany", "/radio/nourin_siddig"];
        var backupFirst = ["/radio/saad_alghamdi", "/radio/mohammed_ayyub",
          "/radio/mahmoud_khalil_alhussary_warsh", "/radio/eid"];
        var radios = (data.radios || []).map(function (r) {
          var primary = String(r.url || "").replace("backup.qurango.net", "qurango.net");
          return {
            id: Number(r.id || 0),
            name: String(r.name || "").replace(/[*]+/g, "").replace(/[-–—\s]+$/u, "").trim(),
            url: backupFirst.some(function (slug) { return primary.endsWith(slug); })
              ? primary.replace("://qurango.net", "://backup.qurango.net") : primary,
          };
        }).filter(function (r) {
          return r.name &&
            (r.url.indexOf("https://qurango.net/") === 0 ||
             r.url.indexOf("https://backup.qurango.net/") === 0) &&
            !dead.some(function (slug) { return r.url.endsWith(slug); });
        });
        return { radios: radios, error: radios.length ? null : "لم تصل قائمة الإذاعات." };
      } catch (e) {
        return { radios: [], error: "تعذّر تحميل الإذاعات الآن، تحقق من الاتصال." };
      }
    },
    getReciterLibrary: async function () {
      try {
        var data = await fetchJson("https://www.mp3quran.net/api/v3/reciters?language=ar", 30000);
        var cap = function (v, max) {
          return typeof v === "string" ? v.trim().slice(0, max) : "";
        };
        var reciters = (data.reciters || []).map(function (r) {
          var moshafs = (Array.isArray(r.moshaf) ? r.moshaf : []).map(function (m, i) {
            var server = cap(m.server, 300);
            var seen = {}, surahs = [];
            cap(m.surah_list, 600).split(",").map(Number).forEach(function (n) {
              if (Number.isInteger(n) && n >= 1 && n <= 114 && !seen[n]) {
                seen[n] = 1; surahs.push(n);
              }
            });
            surahs.sort(function (a, b) { return a - b; });
            return {
              id: Number(m.id) || i + 1,
              name: cap(m.name, 160) || "مصحف",
              server: server.endsWith("/") ? server : server + "/",
              surahs: surahs,
            };
          }).filter(function (m) {
            return m.server.indexOf("https://") === 0 && m.surahs.length > 0;
          }).slice(0, 12);
          return { id: Number(r.id) || 0, name: cap(r.name, 160), moshafs: moshafs };
        }).filter(function (r) {
          return r.id > 0 && r.name && r.moshafs.length > 0;
        }).slice(0, 400);
        return { reciters: reciters, error: reciters.length ? null : "تعذّر تحميل مكتبة القراء الآن، تحقق من الاتصال." };
      } catch (e) {
        return { reciters: [], error: "تعذّر تحميل مكتبة القراء الآن، تحقق من الاتصال." };
      }
    },
    resolveRadioStream: function (args) {
      var url = String(args.url || "");
      return { url: url.indexOf("https://") === 0 ? url : null };
    },
    getHaramainLive: function () {
      return { videoId: null };
    },
    getNawawi: async function () {
      try {
        var data = await fetchJson(
          "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-nawawi.json", 30000);
        var hadiths = (data.hadiths || []).map(function (h) {
          return { n: Number(h.hadithnumber || 0),
            text: String(h.text || "").replace(/<br\s*\/?>/g, " ") };
        });
        return { hadiths: hadiths, error: hadiths.length ? null : "لم تصل الأحاديث." };
      } catch (e) {
        return { hadiths: [], error: "تعذّر تحميل الأربعين النووية الآن، تحقق من الاتصال." };
      }
    },
    searchAyahs: async function (args) {
      var edition = args.edition || "quran-simple-clean";
      var run = async function (query) {
        var data = await fetchJson("https://api.alquran.cloud/v1/search/" +
          encodeURIComponent(query) + "/all/" + edition);
        var matches = ((data.data && data.data.matches) || []).slice(0, 40).map(function (m) {
          var surah = m.surah || {};
          return {
            surah: Number(surah.number || 0),
            surahName: plainSurahName(String(surah.name || ""), true),
            ayah: Number(m.numberInSurah || 0),
            text: String(m.text || ""),
          };
        });
        return { matches: matches,
          total: Number((data.data && data.data.count) || matches.length), error: null };
      };
      try {
        return await run(args.query);
      } catch (err) {
        if (err && err.message === "HTTP 404") {
          var plain = String(args.query)
            .replace(/[ً-ٰٟـ]/g, "")
            .replace(/[ٱإأآ]/g, "ا")
            .split(/\s+/)
            .map(function (w) { return w.replace(/^ال/, ""); })
            .filter(function (w) { return w.length >= 2; })
            .join(" ");
          if (plain && plain !== args.query) {
            try { return await run(plain); } catch (e2) { /* fall through */ }
          }
          return { matches: [], total: 0, error: null };
        }
        return { matches: [], total: 0, error: "تعذّر البحث الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    getPage: async function (args) {
      try {
        var data = await fetchJson("https://api.alquran.cloud/v1/page/" + args.page + "/quran-uthmani");
        var raw = (data.data && data.data.ayahs) || [];
        var ayahs = raw.map(function (a) {
          var surah = a.surah || {};
          return {
            number: Number(a.number), numberInSurah: Number(a.numberInSurah),
            surah: Number(surah.number || 0),
            surahName: plainSurahName(String(surah.name || ""), true),
            text: String(a.text || ""),
          };
        });
        return { page: args.page, juz: Number((raw[0] && raw[0].juz) || 0),
          ayahs: ayahs, error: ayahs.length ? null : "لم تصل الصفحة." };
      } catch (e) {
        return { page: args.page, juz: 0, ayahs: [],
          error: "تعذّر تحميل الصفحة الآن، تحقق من الاتصال." };
      }
    },
    getMushafPage: async function (args) {
      try {
        var data = await fetchJson("https://api.quran.com/api/v4/verses/by_page/" + args.page +
          "?words=true&word_fields=code_v2,text_qpc_hafs,text_uthmani,page_number,line_number&per_page=50");
        var verses = (data.verses || []).map(function (v) {
          var parts = String(v.verse_key || "").split(":").map(Number);
          var words = (v.words || []).map(function (w) {
            return {
              position: Number(w.position || 0),
              charType: String(w.char_type_name || "word"),
              codeV2: String(w.code_v2 || ""),
              text: String(w.text_qpc_hafs || w.text_uthmani || ""),
              line: Number(w.line_number || 0),
            };
          }).filter(function (w) {
            return w.position > 0 && w.line >= 1 && w.line <= 15;
          });
          return {
            surah: parts[0] || 0, ayah: parts[1] || 0,
            juz: Number(v.juz_number || 0), hizb: Number(v.hizb_number || 0),
            rub: Number(v.rub_el_hizb_number || 0),
            text: words.filter(function (w) { return w.charType === "word"; })
              .map(function (w) { return w.text; }).join(" "),
            words: words,
          };
        }).filter(function (v) {
          return v.surah >= 1 && v.ayah >= 1 && v.words.length > 0;
        });
        var first = verses[0] || {};
        return { page: args.page, juz: first.juz || 0, hizb: first.hizb || 0,
          rub: first.rub || 0, verses: verses,
          error: verses.length ? null : "لم تصل صفحة المصحف." };
      } catch (e) {
        return { page: args.page, juz: 0, hizb: 0, rub: 0, verses: [],
          error: "تعذّر تحميل صفحة المصحف الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    getWords: async function (args) {
      try {
        var data = await fetchJson(
          "https://api.alquran.cloud/v1/surah/" + args.number + "/quran-wordbyword");
        var ayahs = ((data.data && data.data.ayahs) || []).map(function (a) {
          return {
            numberInSurah: Number(a.numberInSurah),
            words: String(a.text || "").split("$")
              .map(function (c) { return c.trim(); }).filter(Boolean)
              .map(function (chunk) {
                var parts = chunk.split("|");
                return { arabic: (parts[0] || "").trim(),
                  meaning: (parts[1] || "").replace(/`/g, "").trim() };
              }).filter(function (w) { return w.arabic; }),
          };
        });
        return { ayahs: ayahs, error: ayahs.length ? null : "لم تصل معاني الكلمات." };
      } catch (e) {
        return { ayahs: [], error: "تعذّر تحميل معاني الكلمات الآن، تحقق من الاتصال." };
      }
    },
    getBookText: async function (args) {
      var stripHtml = function (html) {
        return String(html)
          .replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n")
          .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ")
          .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
          .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      };
      try {
        var data = await fetchJson("https://api.quranpedia.net/v1/ayah/" +
          args.surah + "/" + args.ayah + "/book/" + args.book);
        var rawText = (data.content || []).map(function (c) {
          return stripHtml(String(c.text || ""));
        }).filter(Boolean).join("\n\n");
        var quoteOnly = args.book === 3 &&
          /^(\{[^}]*\}\s*)?﴿[\s\S]*﴾[.\s]*$/.test(rawText.trim());
        var text = quoteOnly ? "" : rawText;
        var book = data.book || {};
        var author = (book.author && (book.author.full_name || book.author.ar_name)) || "";
        return {
          title: args.book === 2013
            ? "معاني الكلمات من كتاب السراج في بيان غريب القرآن"
            : (book.short_name || book.name || ""),
          author: author,
          text: text,
          error: text ? null : quoteOnly
            ? "شرح السعدي لهذه الآية ملحق في المصدر بالآية التي بعدها؛ افتح الآية التالية لقراءته."
            : args.book === 2013
              ? "لا توجد كلمات غريبة مشروحة لهذه الآية في كتاب السراج."
              : "لم يصل النص لهذه الآية.",
        };
      } catch (e) {
        return { title: "", author: "", text: "",
          error: "تعذّر التحميل الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    getWordAudio: async function (args) {
      var voiceDefs = [
        { key: "husary", label: "الحصري", id: 6 },
        { key: "husary-muallim", label: "الحصري المعلّم", id: 12 },
        { key: "minshawi", label: "المنشاوي", id: 8 },
      ];
      try {
        var results = await Promise.all([
          fetchJson("https://api.quran.com/api/v4/verses/by_key/" + args.surah + ":" + args.ayah +
            "?words=true&word_fields=text_uthmani,audio_url"),
        ].concat(voiceDefs.map(function (v) {
          return fetchJson("https://api.quran.com/api/v4/recitations/" + v.id +
            "/by_ayah/" + args.surah + ":" + args.ayah + "?fields=segments")
            .catch(function () { return { audio_files: [] }; });
        })));
        var verseData = results[0];
        var words = (((verseData.verse || {}).words) || [])
          .filter(function (w) { return w.char_type_name === "word"; })
          .map(function (w) {
            var tr = w.translation || {}, tl = w.transliteration || {};
            return {
              position: Number(w.position || 0),
              text: String(w.text_uthmani || w.text || ""),
              audioUrl: typeof w.audio_url === "string" &&
                /^[\w./-]+$/.test(w.audio_url) && w.audio_url.indexOf("..") < 0
                ? "https://audio.qurancdn.com/" + w.audio_url.replace(/^\/+/, "")
                : null,
              meaningEn: String(tr.text || ""),
              transliteration: String(tl.text || ""),
            };
          }).filter(function (w) { return w.position > 0 && w.text; });
        var voices = voiceDefs.map(function (def, i) {
          var file = ((results[i + 1] || {}).audio_files || [])[0] || {};
          var rawUrl = String(file.url || "");
          var url = rawUrl.indexOf("//") === 0 ? "https:" + rawUrl
            : rawUrl.indexOf("http") === 0 ? rawUrl
            : rawUrl ? "https://audio.qurancdn.com/" + rawUrl.replace(/^\//, "") : "";
          var segments = (file.segments || [])
            .filter(function (seg) { return Array.isArray(seg) && seg.length >= 4; })
            .map(function (seg) {
              return { position: Number(seg[1] || 0),
                startMs: Number(seg[2] || 0), endMs: Number(seg[3] || 0) };
            }).filter(function (seg) {
              return seg.position > 0 && seg.endMs > seg.startMs;
            });
          return { key: def.key, label: def.label, url: url, segments: segments };
        }).filter(function (v) {
          return /^https:\/\/(audio\.qurancdn\.com|verses\.quran\.com|download\.quranicaudio\.com|mirrors\.quranicaudio\.com|cdn\.islamic\.network)\//.test(v.url) &&
            v.segments.length > 0;
        });
        return { words: words, voices: voices,
          error: words.length ? null : "لم تصل كلمات الآية." };
      } catch (e) {
        return { words: [], voices: [],
          error: "تعذّر تحميل صوت الكلمات الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    getRangeRefs: async function (args) {
      var max = args.kind === "juz" ? 30 : args.kind === "hizb" ? 60 : 240;
      if (args.value > max) return { refs: [], error: "رقم خارج النطاق." };
      try {
        var refs = [], seen = {};
        for (var page = 1; page <= 10; page++) {
          var data = await fetchJson("https://api.quran.com/api/v4/verses/by_" +
            args.kind + "/" + args.value + "?per_page=300&page=" + page + "&fields=verse_key");
          var verses = data.verses || [];
          verses.forEach(function (v) {
            var parts = String(v.verse_key || "").split(":").map(Number);
            var key = parts[0] + ":" + parts[1];
            if (parts[0] >= 1 && parts[0] <= 114 && parts[1] >= 1 && !seen[key]) {
              seen[key] = 1;
              refs.push({ surah: parts[0], ayah: parts[1] });
            }
          });
          if (verses.length < 300) break;
        }
        return { refs: refs, error: refs.length ? null : "لم يصل المدى." };
      } catch (e) {
        return { refs: [], error: "تعذّر تحميل المدى الآن، تحقق من الاتصال." };
      }
    },
    nearbyMosques: function (args) { return nearby(args, "mosque"); },
    nearbyHalal: function (args) { return nearby(args, "halal"); },
    getQuranIndex: async function (args) {
      var edition = args.edition || "quran-simple-clean";
      try {
        var data = await fetchJson("https://api.alquran.cloud/v1/quran/" + edition, 60000);
        var surahs = (data.data && data.data.surahs) || [];
        var surahNames = surahs.map(function (s) { return plainSurahName(s.name); });
        var ayahs = [];
        surahs.forEach(function (s) {
          (s.ayahs || []).forEach(function (a) {
            ayahs.push({ surah: s.number, ayah: a.numberInSurah, page: a.page,
              text: String(a.text || "").replace(/^\uFEFF/, "") });
          });
        });
        return { surahNames: surahNames, ayahs: ayahs,
          error: ayahs.length >= 6200 ? null : "لم يصل فهرس المصحف كاملاً." };
      } catch (e) {
        return { surahNames: [], ayahs: [],
          error: "تعذّر تحميل فهرس المصحف الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    /* ---- community boards (trial: this device) ---- */
    listDuaPosts: function (args) {
      var s = loadState();
      var posts = s.duaPosts.filter(function (p) { return p.reports < 3; })
        .sort(function (a, b) { return b.id - a.id; })
        .slice(0, args.limit || 50)
        .map(function (p) {
          return { id: p.id, name: p.name, text: p.text, amin: p.amin,
            createdAt: p.createdAt, mine: !!args.authorKey && p.authorKey === args.authorKey };
        });
      return { posts: posts, error: null };
    },
    postDua: function (args) {
      var text = cleanText(args.text), name = cleanText(args.name || "").slice(0, 30);
      if (text.length < 3) return { id: null, error: "اكتب دعاءك في ثلاث حروف على الأقل." };
      if (hasContactInfo(text) || hasContactInfo(name)) {
        return { id: null, error: "لا تُنشر الروابط أو أرقام التواصل في مجتمع الأدعية؛ اكتب دعاءك فقط." };
      }
      var s = loadState();
      var post = { id: s.nextId++, name: name, text: text.slice(0, 500), amin: 0,
        reports: 0, authorKey: String(args.authorKey || ""), createdAt: Date.now(),
        aminBy: [], reportBy: [] };
      s.duaPosts.push(post);
      saveState();
      return { id: post.id, error: null };
    },
    aminDua: function (args) {
      var s = loadState();
      var post = s.duaPosts.find(function (p) { return p.id === args.id; });
      if (!post || post.reports >= 3) return { amin: null, error: "هذا الدعاء لم يعد ظاهراً." };
      if (post.aminBy.indexOf(args.deviceKey) < 0) {
        post.aminBy.push(args.deviceKey);
        post.amin += 1;
        saveState();
      }
      return { amin: post.amin, error: null };
    },
    reportDua: function (args) {
      var s = loadState();
      var post = s.duaPosts.find(function (p) { return p.id === args.id; });
      if (!post) return { hidden: true, error: null };
      if (post.reportBy.indexOf(args.deviceKey) < 0) {
        post.reportBy.push(args.deviceKey);
        post.reports += 1;
        saveState();
      }
      return { hidden: post.reports >= 3, error: null };
    },
    deleteDuaPost: function (args) {
      var s = loadState();
      var i = s.duaPosts.findIndex(function (p) { return p.id === args.id; });
      if (i < 0) return { deleted: true, error: null };
      if (s.duaPosts[i].authorKey !== args.authorKey) {
        return { deleted: false, error: "هذا الدعاء ليس من هذا الجهاز." };
      }
      s.duaPosts.splice(i, 1);
      saveState();
      return { deleted: true, error: null };
    },
    listTadabburPosts: function (args) {
      var s = loadState();
      var posts = s.tadabburPosts.filter(function (p) {
          return p.reports < 3 && (!args.surah || p.surah === args.surah);
        })
        .sort(function (a, b) { return b.id - a.id; })
        .slice(0, args.limit || 50)
        .map(function (p) {
          return { id: p.id, name: p.name, surah: p.surah, ayah: p.ayah,
            text: p.text, likes: p.likes, createdAt: p.createdAt,
            mine: !!args.authorKey && p.authorKey === args.authorKey };
        });
      return { posts: posts, error: null };
    },
    postTadabbur: function (args) {
      var text = cleanText(args.text), name = cleanText(args.name || "").slice(0, 30);
      if (text.length < 10) return { id: null, error: "اكتب تدبراً أوضح في عشر حروف على الأقل." };
      if (hasContactInfo(text) || hasContactInfo(name)) {
        return { id: null, error: "لا تُنشر الروابط أو أرقام التواصل في التدبرات؛ اكتب تدبرك فقط." };
      }
      var s = loadState();
      var post = { id: s.nextId++, name: name, surah: args.surah, ayah: args.ayah,
        text: text.slice(0, 600), likes: 0, reports: 0,
        authorKey: String(args.authorKey || ""), createdAt: Date.now(),
        likeBy: [], reportBy: [] };
      s.tadabburPosts.push(post);
      saveState();
      return { id: post.id, error: null };
    },
    likeTadabbur: function (args) {
      var s = loadState();
      var post = s.tadabburPosts.find(function (p) { return p.id === args.id; });
      if (!post || post.reports >= 3) return { likes: null, error: "هذا التدبر لم يعد ظاهراً." };
      if (post.likeBy.indexOf(args.deviceKey) < 0) {
        post.likeBy.push(args.deviceKey);
        post.likes += 1;
        saveState();
      }
      return { likes: post.likes, error: null };
    },
    reportTadabbur: function (args) {
      var s = loadState();
      var post = s.tadabburPosts.find(function (p) { return p.id === args.id; });
      if (!post) return { hidden: true, error: null };
      if (post.reportBy.indexOf(args.deviceKey) < 0) {
        post.reportBy.push(args.deviceKey);
        post.reports += 1;
        saveState();
      }
      return { hidden: post.reports >= 3, error: null };
    },
    deleteTadabburPost: function (args) {
      var s = loadState();
      var i = s.tadabburPosts.findIndex(function (p) { return p.id === args.id; });
      if (i < 0) return { deleted: true, error: null };
      if (s.tadabburPosts[i].authorKey !== args.authorKey) {
        return { deleted: false, error: "لا تستطيع حذف تدبر غيرك." };
      }
      s.tadabburPosts.splice(i, 1);
      saveState();
      return { deleted: true, error: null };
    },
    /* ---- wird groups (trial: this device) ---- */
    createWirdGroup: function (args) {
      var name = cleanText(args.name), ownerName = cleanText(args.ownerName);
      if (hasContactInfo(name) || hasContactInfo(ownerName)) {
        return { code: null, error: "اسم المجموعة واسمك بلا روابط أو أرقام تواصل." };
      }
      var s = loadState();
      var alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
      var code = "";
      for (var attempt = 0; attempt < 20 && !code; attempt++) {
        var candidate = "";
        var bytes = new Uint8Array(8);
        (window.crypto || {}).getRandomValues
          ? window.crypto.getRandomValues(bytes)
          : bytes.forEach(function (_, i) { bytes[i] = Math.floor(Math.random() * 256); });
        bytes.forEach(function (b) { candidate += alphabet[b % alphabet.length]; });
        if (!s.wirdGroups[candidate]) code = candidate;
      }
      if (!code) return { code: null, error: "تعذّر إنشاء كود فريد، حاول مجدداً." };
      s.wirdGroups[code] = {
        code: code, name: name.slice(0, 50),
        pagesPerDay: Math.max(1, Math.min(100, Number(args.pagesPerDay) || 5)),
        startPage: Math.max(1, Math.min(604, Number(args.startPage) || 1)),
        startDate: /^\d{4}-\d{2}-\d{2}$/.test(String(args.startDate || ""))
          ? args.startDate : new Date().toISOString().slice(0, 10),
        visibility: args.visibility === "public" ? "public" : "private",
        icon: args.icon || "book",
        color: /^#[0-9a-fA-F]{6}$/.test(String(args.color || "")) ? args.color : "#14532d",
        members: [{ key: String(args.memberKey || ""), name: ownerName.slice(0, 30) }],
        progress: [],
      };
      saveState();
      return { code: code, error: null };
    },
    joinWirdGroup: function (args) {
      var s = loadState();
      var code = String(args.code || "").trim().toUpperCase();
      var group = s.wirdGroups[code];
      if (!group) {
        return { groupName: null, error: "لا مجموعة بهذا الكود؛ تحقق منه وحاول مجدداً." };
      }
      var name = cleanText(args.name);
      if (hasContactInfo(name)) {
        return { groupName: null, error: "اسم العرض بلا روابط أو أرقام تواصل." };
      }
      if (!group.members.some(function (m) { return m.key === args.memberKey; })) {
        group.members.push({ key: String(args.memberKey || ""), name: name.slice(0, 30) });
        saveState();
      }
      return { groupName: group.name, error: null };
    },
    getWirdGroup: function (args) {
      var s = loadState();
      var code = String(args.code || "").trim().toUpperCase();
      var group = s.wirdGroups[code];
      if (!group) return { group: null, error: "لا مجموعة بهذا الكود." };
      var today = /^\d{4}-\d{2}-\d{2}$/.test(String(args.today || ""))
        ? args.today : new Date().toISOString().slice(0, 10);
      var dayMs = 86400000;
      var startMs = new Date(group.startDate + "T12:00:00Z").getTime();
      var todayMs = new Date(today + "T12:00:00Z").getTime();
      var dayIndex = Math.max(0, Math.floor((todayMs - startMs) / dayMs));
      var todayFrom = ((group.startPage - 1 + dayIndex * group.pagesPerDay) % 604) + 1;
      var todayTo = ((todayFrom - 1 + group.pagesPerDay - 1) % 604) + 1;
      var dateOf = function (offset) {
        return new Date(todayMs - offset * dayMs).toISOString().slice(0, 10);
      };
      var members = group.members.map(function (m) {
        var mine = group.progress.filter(function (r) {
          return r.key === m.key && r.date <= today;
        });
        var todayRow = mine.find(function (r) { return r.date === today; });
        var totalPages = mine.reduce(function (n, r) { return n + r.pages; }, 0);
        var doneDays = {};
        mine.forEach(function (r) { if (r.done) doneDays[r.date] = 1; });
        var streak = 0;
        for (var i = 0; i < 365; i++) {
          if (doneDays[dateOf(i)]) streak++;
          else if (i === 0) continue;
          else break;
        }
        var activity = function (days) {
          return mine.filter(function (r) { return r.date >= dateOf(days - 1); })
            .reduce(function (n, r) { return n + r.pages; }, 0);
        };
        return {
          name: m.name, mine: !!args.memberKey && m.key === args.memberKey,
          doneToday: !!(todayRow && todayRow.done),
          pagesToday: todayRow ? todayRow.pages : 0,
          pledgedToday: todayRow ? todayRow.pledged : 0,
          totalPages: totalPages, points: totalPages,
          khatmahs: Math.floor(totalPages / 604),
          activity7: activity(7), activity30: activity(30), streak: streak,
        };
      }).sort(function (a, b) { return b.points - a.points; });
      var sharedStreak = 0;
      if (group.members.length > 0) {
        for (var i2 = 0; i2 < 365; i2++) {
          var date = dateOf(i2);
          if (date < group.startDate) break;
          var allDone = group.members.every(function (m) {
            return group.progress.some(function (r) {
              return r.key === m.key && r.date === date && r.done;
            });
          });
          if (allDone) sharedStreak++;
          else if (i2 === 0) continue;
          else break;
        }
      }
      return {
        group: {
          code: group.code, name: group.name, pagesPerDay: group.pagesPerDay,
          startPage: group.startPage, startDate: group.startDate,
          visibility: group.visibility, icon: group.icon, color: group.color,
          todayFrom: todayFrom, todayTo: todayTo, sharedStreak: sharedStreak,
          members: members,
        },
        error: null,
      };
    },
    markWirdProgress: function (args) {
      var s = loadState();
      var code = String(args.code || "").trim().toUpperCase();
      var group = s.wirdGroups[code];
      if (!group) return { ok: false, error: "لا مجموعة بهذا الكود." };
      if (!group.members.some(function (m) { return m.key === args.memberKey; })) {
        return { ok: false, error: "انضم إلى المجموعة أولاً." };
      }
      if (args.pages > group.pagesPerDay + args.pledged) {
        return { ok: false, error: "الصفحات المسجلة أكثر من ورد اليوم ومزايدتك." };
      }
      if (args.done && args.pages < group.pagesPerDay) {
        return { ok: false, error: "لا يُعلَّم اليوم منجزاً قبل إتمام صفحات الورد." };
      }
      var row = group.progress.find(function (r) {
        return r.key === args.memberKey && r.date === args.date;
      });
      if (row) {
        row.pages = args.pages; row.pledged = args.pledged; row.done = !!args.done;
      } else {
        group.progress.push({ key: String(args.memberKey), date: args.date,
          pages: args.pages, pledged: args.pledged, done: !!args.done });
      }
      saveState();
      return { ok: true, error: null };
    },
    listPublicWirdGroups: function (args) {
      var s = loadState();
      var groups = Object.keys(s.wirdGroups)
        .map(function (k) { return s.wirdGroups[k]; })
        .filter(function (g) { return g.visibility === "public"; })
        .slice(0, args.limit || 30)
        .map(function (g) {
          return { code: g.code, name: g.name, pagesPerDay: g.pagesPerDay,
            startPage: g.startPage, icon: g.icon, color: g.color,
            members: g.members.length };
        });
      return { groups: groups, error: null };
    },
    askWithSources: async function (args) {
      var question = cleanText(args.question).replace(/\s+/g, " ");
      if (question.length < 4) {
        return { answer: null, sources: [], needsScholar: true,
          error: "اكتب سؤالك في أربع حروف على الأقل." };
      }
      var stop = { "ما": 1, "هل": 1, "كيف": 1, "متى": 1, "أين": 1, "لماذا": 1,
        "من": 1, "في": 1, "على": 1, "إلى": 1, "عن": 1, "أن": 1, "إن": 1,
        "هو": 1, "هي": 1, "حكم": 1, "يجوز": 1, "أريد": 1, "عندي": 1, "الله": 1 };
      var words = question.replace(/[؟?.,،؛:()«»"']/g, " ")
        .replace(/[ً-ٰٟـ]/g, "").split(/\s+/)
        .filter(function (w) { return w.length >= 3 && !stop[w]; })
        .sort(function (a, b) { return b.length - a.length; }).slice(0, 3);
      var scored = {};
      for (var wi = 0; wi < words.length; wi++) {
        try {
          var data = await fetchJson("https://api.alquran.cloud/v1/search/" +
            encodeURIComponent(words[wi]) + "/all/quran-simple-clean", 20000);
          ((data.data && data.data.matches) || []).slice(0, 250).forEach(function (m) {
            var surah = m.surah || {};
            var row = {
              surah: Number(surah.number || 0),
              surahName: plainSurahName(String(surah.name || ""), true).slice(0, 80),
              ayah: Number(m.numberInSurah || 0),
              text: String(m.text || "").trim().slice(0, 4000),
            };
            if (!(row.surah >= 1 && row.surah <= 114 && row.ayah >= 1) ||
                !row.surahName || !row.text) return;
            var key = row.surah + ":" + row.ayah;
            if (scored[key]) return;
            var tokens = row.text.split(/\s+/);
            var score = 0;
            words.forEach(function (w) {
              if (tokens.indexOf(w) >= 0) score += 4;
              else if (row.text.indexOf(w) >= 0) score += 1;
            });
            if (question.indexOf("الله") >= 0 && tokens.indexOf("الله") >= 0) score += 2;
            var qWords = question.replace(/[؟?.,،؛:()«»"']/g, " ")
              .split(/\s+/).filter(Boolean);
            for (var i = 0; i + 1 < qWords.length; i++) {
              var pair = qWords[i] + " " + qWords[i + 1];
              if (pair.length >= 7 && row.text.indexOf(pair) >= 0) score += 8;
            }
            score += Math.max(0, 3 - tokens.length / 25);
            row.score = score;
            scored[key] = row;
          });
        } catch (e) { /* a word with no matches is fine */ }
      }
      var sources = Object.keys(scored).map(function (k) { return scored[k]; })
        .sort(function (a, b) { return b.score - a.score; }).slice(0, 8)
        .map(function (r) {
          return { surah: r.surah, surahName: r.surahName, ayah: r.ayah, text: r.text };
        });
      return {
        answer: null, sources: sources, needsScholar: true,
        error: "تعذّر توليد الإجابة الآن؛ هذه الآيات المسترجعة لسؤالك، وللفتوى الشخصية راجع أهل العلم الموثوقين.",
      };
    },
    getGoldPrice: async function () {
      try {
        var data = await fetchJson("https://api.gold-api.com/price/XAU", 15000);
        var ounce = Number(data.price || 0);
        if (!isFinite(ounce) || ounce < 1 || ounce > 100000) throw new Error("no price");
        return {
          usdPerOunce: ounce, usdPerGram: ounce / 31.1034768,
          updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : null,
          error: null,
        };
      } catch (e) {
        return { usdPerOunce: null, usdPerGram: null, updatedAt: null,
          error: "تعذّر جلب سعر الذهب الآن؛ أدخل سعر الغرام يدوياً من صائغك." };
      }
    },
    getHadithByNumber: async function (args) {
      var empty = { found: false, text: "", grades: [], referenceBook: 0,
        referenceHadith: 0, section: "", total: 0 };
      try {
        var data = await fetchJson(
          "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-" +
            args.book + ".min.json", 60000);
        var hadiths = data.hadiths || [];
        var hit = hadiths.find(function (h) {
          return Number(h.hadithnumber || 0) === args.number;
        });
        if (!hit) {
          return Object.assign({}, empty, { total: hadiths.length,
            error: "لا يوجد حديث برقم " + args.number + " في هذا الكتاب (فيه " +
              hadiths.length + " حديثاً مرقماً في المصدر)." });
        }
        if (!String(hit.text || "").trim()) {
          return Object.assign({}, empty, { total: hadiths.length,
            error: "الحديث رقم " + args.number +
              " في مصدر هذا الكتاب بلا نص (إحالة إلى موضع آخر)؛ جرّب رقماً قريباً منه." });
        }
        var ref = hit.reference || {};
        var referenceBook = Number(ref.book || 0);
        var grades = (Array.isArray(hit.grades) ? hit.grades : []).map(function (g) {
          return { name: String(g.name || ""), grade: String(g.grade || "") };
        }).filter(function (g) { return g.grade; });
        var sections = (data.metadata && data.metadata.sections) || {};
        return {
          found: true,
          text: String(hit.text || "").replace(/<br\s*\/?>/gi, " ")
            .replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim(),
          grades: grades, referenceBook: referenceBook,
          referenceHadith: Number(ref.hadith || 0),
          section: String(sections[String(referenceBook)] || ""),
          total: hadiths.length, error: null,
        };
      } catch (e) {
        return Object.assign({}, empty,
          { error: "تعذّر تحميل الكتاب الآن، تحقق من الاتصال وحاول مجدداً." });
      }
    },
    /* Standalone additions round 19: same public sources as the full
       version, fetched directly; nothing graded or attributed here. */
    searchHadiths: async function (args) {
      var labels = { bukhari: "صحيح البخاري", muslim: "صحيح مسلم",
        abudawud: "سنن أبي داود", tirmidhi: "جامع الترمذي", nasai: "سنن النسائي",
        ibnmajah: "سنن ابن ماجه", malik: "موطأ مالك", nawawi: "الأربعون النووية",
        qudsi: "الأحاديث القدسية" };
      var norm = function (v) {
        return String(v).replace(/[ً-ٰٟۖ-ۭـ]/g, "").replace(/[إأآٱ]/g, "ا")
          .replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
      };
      var needle = norm(args.query || "");
      var results = [], searched = [], failures = 0;
      for (var bi = 0; bi < (args.books || []).length; bi++) {
        var book = args.books[bi];
        try {
          var data = await fetchJson(
            "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-" +
              book + ".min.json", 60000);
          var hadiths = data.hadiths || [];
          var sections = (data.metadata && data.metadata.sections) || {};
          var hits = 0;
          for (var i = 0; i < hadiths.length; i++) {
            var h = hadiths[i];
            var text = String(h.text || "").replace(/<br\s*\/?>/gi, " ")
              .replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
            if (!text || norm(text).indexOf(needle) < 0) continue;
            hits++;
            if (results.length < 40) {
              var ref = h.reference || {};
              results.push({ book: book, bookLabel: labels[book] || book,
                number: Number(h.hadithnumber || 0), text: text.slice(0, 1600),
                section: String(sections[String(Number(ref.book || 0))] || ""),
                grades: (Array.isArray(h.grades) ? h.grades : []).map(function (g) {
                  return { name: String(g.name || ""), grade: String(g.grade || "") };
                }).filter(function (g) { return g.grade; }) });
            }
          }
          searched.push({ book: book, bookLabel: labels[book] || book,
            total: hadiths.length, hits: hits });
        } catch (e) {
          failures++;
          searched.push({ book: book, bookLabel: labels[book] || book, total: 0, hits: 0 });
        }
      }
      return { results: results, searched: searched,
        error: failures === (args.books || []).length
          ? "تعذّر تحميل كتب الحديث الآن، تحقق من الاتصال وحاول مجدداً."
          : failures > 0 ? "بعض الكتب لم تُحمّل؛ النتائج من الكتب التي وصلت فقط." : null };
    },
    narratorCounts: async function (args) {
      var norm = function (v) {
        return String(v).replace(/[ً-ٰٟۖ-ۭـ]/g, "").replace(/[إأآٱ]/g, "ا")
          .replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/\s+/g, " ").trim();
      };
      try {
        var data = await fetchJson(
          "https://cdn.jsdelivr.net/gh/fawazahmed0/hadith-api@1/editions/ara-" +
            args.book + ".min.json", 60000);
        var texts = (data.hadiths || []).map(function (h) { return norm(h.text || ""); });
        return { counts: (args.names || []).map(function (name) {
            return { name: name, count: texts.filter(function (t) {
              return t.indexOf(norm(name)) >= 0; }).length };
          }), total: texts.length, error: null };
      } catch (e) {
        return { counts: [], total: 0, error: "تعذّر تحميل الكتاب الآن، تحقق من الاتصال." };
      }
    },
    getTafsirCompare: async function (args) {
      var books = [
        { id: 16, label: "التفسير الميسر", author: "نخبة من العلماء — مجمع الملك فهد" },
        { id: 91, label: "تفسير السعدي", author: "عبد الرحمن بن ناصر السعدي" },
        { id: 14, label: "تفسير ابن كثير", author: "إسماعيل بن عمر بن كثير" },
        { id: 15, label: "تفسير الطبري", author: "محمد بن جرير الطبري" },
        { id: 90, label: "تفسير القرطبي", author: "محمد بن أحمد القرطبي" },
        { id: 94, label: "تفسير البغوي", author: "الحسين بن مسعود البغوي" },
        { id: 93, label: "التفسير الوسيط", author: "محمد سيد طنطاوي" }
      ];
      var strip = function (html) {
        return String(html).replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n")
          .replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
          .replace(/&#39;/g, "'").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
      };
      var settled = await Promise.allSettled(books.map(async function (book) {
        var data = await fetchJson("https://api.quran.com/api/v4/tafsirs/" +
          book.id + "/by_ayah/" + args.surah + ":" + args.ayah, 30000);
        var full = strip((data.tafsir && data.tafsir.text) || "");
        return { id: book.id, label: book.label, author: book.author,
          text: full.slice(0, 9000), truncated: full.length > 9000 };
      }));
      var entries = settled.filter(function (r) {
        return r.status === "fulfilled" && r.value.text.length > 0;
      }).map(function (r) { return r.value; });
      return { entries: entries, error: entries.length
        ? (entries.length < books.length
            ? "بعض التفاسير لم تصل لهذه الآية؛ المعروض ما وصل من المصدر." : null)
        : "تعذّر تحميل التفاسير الآن، تحقق من الاتصال وحاول مجدداً." };
    },
    getTimingsSource: async function (args) {
      try {
        var data = await fetchJson("https://api.aladhan.com/v1/timings/" + args.date +
          "?latitude=" + args.latitude + "&longitude=" + args.longitude +
          "&method=" + args.method + "&school=" + (args.school || 0), 30000);
        var payload = data.data || {};
        if (!payload.timings || !payload.timings.Fajr) throw new Error("empty");
        var params = (payload.meta && payload.meta.method && payload.meta.method.params) || {};
        var hijri = payload.date && payload.date.hijri;
        return { timings: payload.timings,
          methodName: String((payload.meta && payload.meta.method && payload.meta.method.name) || ""),
          methodParams: Object.keys(params).map(function (k) {
            return k + ": " + String(params[k]); }).join(" · "),
          timezone: String((payload.meta && payload.meta.timezone) || ""),
          hijri: hijri ? (hijri.day + " " + ((hijri.month && hijri.month.ar) || "") +
            " " + hijri.year + "هـ") : "",
          error: null };
      } catch (e) {
        return { timings: {}, methodName: "", methodParams: "", timezone: "", hijri: "",
          error: "تعذّر جلب المواقيت من المصدر الآن، تحقق من الاتصال وحاول مجدداً." };
      }
    },
    getTranslationEditions: async function () {
      try {
        var data = await fetchJson(
          "https://api.alquran.cloud/v1/edition?format=text&type=translation", 30000);
        var editions = (data.data || []).map(function (e) {
          return { identifier: String(e.identifier || ""), language: String(e.language || ""),
            name: String(e.name || ""), englishName: String(e.englishName || ""),
            direction: String(e.direction || "ltr") };
        }).filter(function (e) { return /^[a-z]{2,3}\.[a-z0-9-]+$/i.test(e.identifier); });
        return { editions: editions, error: editions.length ? null : "لم تصل قائمة الترجمات." };
      } catch (e) {
        return { editions: [], error: "تعذّر تحميل قائمة الترجمات الآن، تحقق من الاتصال." };
      }
    },
    getEditionSurah: async function (args) {
      try {
        var data = await fetchJson("https://api.alquran.cloud/v1/surah/" +
          args.number + "/" + args.edition, 30000);
        var ayahs = ((data.data && data.data.ayahs) || []).map(function (a) {
          return { numberInSurah: Number(a.numberInSurah), text: String(a.text || "") };
        });
        return { ayahs: ayahs, error: ayahs.length ? null : "لم يصل نص الترجمة." };
      } catch (e) {
        return { ayahs: [], error: "تعذّر تحميل الترجمة الآن، تحقق من الاتصال." };
      }
    },
    getAyahAudioData: async function (args) {
      /* The audio CDN sends no CORS header, so the trial cannot read
         the bytes; the video is then made silent and says so. */
      try {
        var res = await origFetch(args.url);
        if (!res.ok) throw new Error("HTTP " + res.status);
        var buf = new Uint8Array(await res.arrayBuffer());
        if (!buf.length || buf.length > 4000000) throw new Error("size");
        var binary = "";
        for (var i = 0; i < buf.length; i += 0x8000) {
          binary += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
        }
        return { base64: btoa(binary), contentType: "audio/mpeg", error: null };
      } catch (e) {
        return { base64: "", contentType: "",
          error: "تعذّر جلب صوت الآية في النسخة التجريبية." };
      }
    },
    /* Shared live rooms (the standalone additions): in the trial the
       room lives on this device, so the host flow, joining by code on
       the same device, and every operation work exactly as built;
       other devices join in the full version. */
    createSharedRoom: function (args) {
      var s = loadState();
      s.sharedRooms = s.sharedRooms || {};
      var label = function (v, max) {
        var c = cleanText(v).slice(0, max);
        return c && !hasContactInfo(c) ? c : "";
      };
      var title = label(args.title, 60);
      var name = label(args.name, 30);
      if (!title || !name) {
        return { room: null, error: "العنوان واسمك بلا روابط أو أرقام تواصل." };
      }
      var phrase = label(args.phrase, 80);
      if (args.kind === "dhikr" && !phrase) {
        return { room: null, error: "اكتب ذكراً واضحاً بلا روابط أو أرقام تواصل." };
      }
      var dueDate = /^\d{4}-\d{2}-\d{2}$/.test(String(args.dueDate || ""))
        ? args.dueDate : "";
      var roomState =
        args.kind === "mushaf"
          ? { status: "open", surah: args.surah || 1, ayah: args.ayah || 1,
              wordIndex: -1, corrections: [], signal: null }
          : args.kind === "khatmah"
            ? { status: "open", dueDate: dueDate, assignments: [], distributedAt: 0 }
            : args.kind === "dhikr"
              ? { status: "open", phrase: phrase, goal: args.goal || 1000,
                  startedAt: Date.now() }
              : args.kind === "halaqa"
                ? { status: "open",
                    description: label(args.description, 240),
                    schedule: label(args.schedule, 80),
                    level: label(args.level, 40),
                    mode: label(args.mode, 40),
                    audience: label(args.audience, 40),
                    area: label(args.area, 60),
                    capacity: args.capacity || 30,
                    announcement: "" }
                : { status: "open", questions: [] };
      var alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
      var code = "";
      for (var attempt = 0; attempt < 20 && !code; attempt++) {
        var candidate = "";
        var bytes = new Uint8Array(8);
        if (window.crypto && window.crypto.getRandomValues) {
          window.crypto.getRandomValues(bytes);
        } else {
          for (var bi = 0; bi < 8; bi++) bytes[bi] = Math.floor(Math.random() * 256);
        }
        for (var ci = 0; ci < 8; ci++) {
          candidate += alphabet[bytes[ci] % alphabet.length];
        }
        if (!s.sharedRooms[candidate]) code = candidate;
      }
      if (!code) return { room: null, error: "تعذّر إنشاء رمز فريد، حاول مجدداً." };
      var now = Date.now();
      s.sharedRooms[code] = {
        code: code, kind: args.kind, title: title, state: roomState,
        version: 1, updatedAt: now, expiresAt: now + 90 * 24 * 3600 * 1000,
        members: [{ id: s.nextId++, key: String(args.deviceKey || ""),
          name: name, role: "host", contribution: 0, lastSeenAt: now }],
      };
      saveState();
      return { room: sharedSnapshot(s.sharedRooms[code], args.deviceKey),
        error: null };
    },
    joinSharedRoom: function (args) {
      var s = loadState();
      s.sharedRooms = s.sharedRooms || {};
      var name = cleanText(args.name).slice(0, 30);
      if (!name || hasContactInfo(name)) {
        return { room: null, error: "اسم العرض بلا روابط أو أرقام تواصل." };
      }
      var code = String(args.code || "").trim().toUpperCase();
      var room = s.sharedRooms[code];
      if (!room || room.kind !== args.kind) {
        return { room: null, error: "لا غرفة بهذا الرمز؛ تحقق منه وحاول مجدداً." };
      }
      if (room.expiresAt < Date.now()) {
        return { room: null, error: "انتهت مدة هذه الغرفة؛ اطلب من المنشئ غرفة جديدة." };
      }
      var mine = room.members.find(function (m) {
        return m.key === String(args.deviceKey || "");
      });
      if (mine) {
        mine.name = name;
        mine.lastSeenAt = Date.now();
      } else {
        var cap = args.kind === "mushaf" ? 30
          : args.kind === "halaqa"
            ? Math.min(100, Math.max(2, Number(room.state.capacity) || 30))
            : 100;
        if (room.members.length >= cap) {
          return { room: null,
            error: "اكتمل عدد المشاركين في هذه الغرفة (" + cap + ")." };
        }
        room.members.push({ id: s.nextId++, key: String(args.deviceKey || ""),
          name: name, role: "member", contribution: 0,
          lastSeenAt: Date.now() });
      }
      saveState();
      return { room: sharedSnapshot(room, args.deviceKey), error: null };
    },
    getSharedRoom: function (args) {
      var s = loadState();
      s.sharedRooms = s.sharedRooms || {};
      var code = String(args.code || "").trim().toUpperCase();
      var room = s.sharedRooms[code];
      var member = room && room.kind === args.kind
        ? room.members.find(function (m) {
            return m.key === String(args.deviceKey || "");
          })
        : null;
      if (!room || !member) {
        return { room: null, error: "لست عضواً في هذه الغرفة، أو رمزها غير صحيح." };
      }
      if (room.expiresAt < Date.now()) {
        return { room: null, error: "انتهت مدة هذه الغرفة؛ اطلب من المنشئ غرفة جديدة." };
      }
      member.lastSeenAt = Date.now();
      saveState();
      return { room: sharedSnapshot(room, args.deviceKey), error: null };
    },
    actSharedRoom: function (args) {
      var s = loadState();
      s.sharedRooms = s.sharedRooms || {};
      var code = String(args.code || "").trim().toUpperCase();
      var room = s.sharedRooms[code];
      var member = room && room.kind === args.kind
        ? room.members.find(function (m) {
            return m.key === String(args.deviceKey || "");
          })
        : null;
      if (!room || !member) {
        return { room: null, error: "لست عضواً في هذه الغرفة، أو رمزها غير صحيح." };
      }
      if (room.expiresAt < Date.now()) {
        return { room: null, error: "انتهت مدة هذه الغرفة؛ اطلب من المنشئ غرفة جديدة." };
      }
      var state = room.state;
      var isHost = member.role === "host";
      var fail = function (error) { return { room: null, error: error }; };
      var label = function (v, max) {
        var c = cleanText(v).slice(0, max);
        return c && !hasContactInfo(c) ? c : "";
      };
      var op = args.operation;
      if (state.status === "closed" && op !== "room-reopen") {
        return fail("هذه الغرفة مغلقة الآن؛ يفتحها منشئها متى شاء.");
      }
      var hostOnly = function () {
        return isHost ? null : fail("هذا الإجراء لمنشئ الغرفة وحده.");
      };
      var next = null;
      if (op === "dhikr-increment") {
        if (args.kind !== "dhikr") return fail("العدّ لمجلس الذكر وحده.");
        var total = room.members.reduce(function (sum, m) {
          return sum + m.contribution;
        }, 0);
        var goal = Number(state.goal || 0);
        if (goal > 0 && total >= goal) {
          return fail("اكتمل هدف المجلس؛ يرفع المنشئ الهدف أو يبدأ مجلساً جديداً.");
        }
        member.contribution += Math.max(1, Math.min(100, args.amount || 1));
        member.lastSeenAt = Date.now();
        room.version += 1;
        room.updatedAt = Date.now();
        room.expiresAt = Date.now() + 90 * 24 * 3600 * 1000;
        saveState();
        return { room: sharedSnapshot(room, args.deviceKey), error: null };
      }
      if (op === "room-close" || op === "room-reopen") {
        var denied0 = hostOnly();
        if (denied0) return denied0;
        next = Object.assign({}, state,
          { status: op === "room-close" ? "closed" : "open" });
      } else if (op.indexOf("mushaf-") === 0) {
        if (args.kind !== "mushaf") {
          return fail("هذا الإجراء لجلسة المصحف المشترك وحدها.");
        }
        if (op === "mushaf-signal") {
          var labels = {
            repeat: "أعد عليّ من فضلك",
            pause: "أحتاج وقفة قصيرة",
            ready: "أنا جاهز للمتابعة",
            question: "عندي سؤال عن هذه الآية",
          };
          next = Object.assign({}, state, { signal: {
            memberId: member.id, name: member.name,
            text: labels[args.signal] || labels.ready, at: Date.now(),
          } });
        } else {
          var denied1 = hostOnly();
          if (denied1) return denied1;
          if (op === "mushaf-position") {
            next = Object.assign({}, state, { surah: args.surah,
              ayah: args.ayah, wordIndex: args.wordIndex });
          } else if (op === "mushaf-correction") {
            var word = label(args.word, 60);
            var kinds = ["نسيان", "تبديل كلمة", "لحن جلي", "لحن خفي", "مد",
              "غنة", "مخرج حرف", "وقف وابتداء", "تشكيل"];
            if (!word || kinds.indexOf(args.correctionKind) < 0) {
              return fail("المس الكلمة واختر نوع التصحيح.");
            }
            var corrections = (Array.isArray(state.corrections)
              ? state.corrections.slice() : []);
            corrections.push({ id: Date.now() + "-" + member.id,
              surah: args.surah, ayah: args.ayah,
              wordIndex: args.wordIndex, word: word,
              kind: args.correctionKind,
              note: label(args.note, 160), at: Date.now() });
            next = Object.assign({}, state, { surah: args.surah,
              ayah: args.ayah, wordIndex: args.wordIndex,
              corrections: corrections.slice(-100) });
          } else {
            next = Object.assign({}, state,
              { corrections: [], wordIndex: -1 });
          }
        }
      } else if (op.indexOf("khatmah-") === 0) {
        if (args.kind !== "khatmah") {
          return fail("هذا الإجراء للختمة الجماعية وحدها.");
        }
        var assignments = (Array.isArray(state.assignments)
          ? state.assignments : []).map(function (a) {
            return { memberId: Number(a.memberId) || 0,
              from: Math.min(604, Math.max(1, Number(a.from) || 1)),
              to: Math.min(604, Math.max(1, Number(a.to) || 1)),
              donePages: Math.max(0, Number(a.donePages) || 0),
              status: String(a.status || "active"),
              updatedAt: Number(a.updatedAt) || 0 };
          });
        if (op === "khatmah-distribute") {
          var denied2 = hostOnly();
          if (denied2) return denied2;
          if (!room.members.length) {
            return fail("لا أعضاء بعد لتوزيع الختمة عليهم.");
          }
          var base = Math.floor(604 / room.members.length);
          var extra = 604 % room.members.length;
          var page = 1;
          var fresh = room.members.map(function (m, i) {
            var size = base + (i < extra ? 1 : 0);
            var segment = { memberId: m.id, from: page,
              to: page + size - 1, donePages: 0, status: "active",
              updatedAt: Date.now() };
            page += size;
            return segment;
          });
          next = Object.assign({}, state,
            { assignments: fresh, distributedAt: Date.now() });
        } else if (op === "khatmah-settings") {
          var denied3 = hostOnly();
          if (denied3) return denied3;
          next = Object.assign({}, state, { dueDate:
            /^\d{4}-\d{2}-\d{2}$/.test(String(args.dueDate || ""))
              ? args.dueDate : "" });
        } else if (op === "khatmah-claim") {
          var atClaim = assignments.findIndex(function (a) {
            return a.status === "released" &&
              a.from + a.donePages === args.from && a.to === args.to;
          });
          if (atClaim < 0) {
            return fail("هذا النصيب لم يعد متاحاً للتسليم؛ حدّث الصفحة وحاول مجدداً.");
          }
          var old = assignments[atClaim];
          var kept = [];
          assignments.forEach(function (a, i) {
            if (i !== atClaim) kept.push(a);
            else if (old.donePages > 0) {
              kept.push(Object.assign({}, old,
                { to: old.from + old.donePages - 1, status: "done",
                  updatedAt: Date.now() }));
            }
          });
          kept.push({ memberId: member.id, from: args.from, to: args.to,
            donePages: 0, status: "active", updatedAt: Date.now() });
          kept.sort(function (a, b) { return a.from - b.from; });
          next = Object.assign({}, state, { assignments: kept });
        } else {
          var atMine = assignments.findIndex(function (a) {
            return a.memberId === member.id && a.from === args.from &&
              a.to === args.to && a.status !== "released";
          });
          if (atMine < 0) return fail("هذا النصيب ليس نصيبك الحالي.");
          var segment2 = assignments[atMine];
          var length = segment2.to - segment2.from + 1;
          if (op === "khatmah-progress") {
            var donePages = Math.min(length,
              Math.max(0, args.pagesDone || 0));
            assignments[atMine] = Object.assign({}, segment2,
              { donePages: donePages,
                status: donePages >= length ? "done" : "active",
                updatedAt: Date.now() });
          } else {
            if (segment2.donePages >= length) {
              return fail("أتممت هذا النصيب؛ لا شيء يسلَّم منه.");
            }
            assignments[atMine] = Object.assign({}, segment2,
              { status: "released", updatedAt: Date.now() });
          }
          next = Object.assign({}, state, { assignments: assignments });
        }
      } else if (op.indexOf("dhikr-") === 0) {
        if (args.kind !== "dhikr") return fail("هذا الإجراء لمجلس الذكر وحده.");
        var denied4 = hostOnly();
        if (denied4) return denied4;
        if (op === "dhikr-settings") {
          var phrase2 = label(args.phrase, 80);
          if (!phrase2) {
            return fail("اكتب ذكراً واضحاً بلا روابط أو أرقام تواصل.");
          }
          next = Object.assign({}, state,
            { phrase: phrase2, goal: args.goal });
        } else {
          room.members.forEach(function (m) { m.contribution = 0; });
          next = Object.assign({}, state, { startedAt: Date.now() });
        }
      } else if (op.indexOf("halaqa-") === 0) {
        if (args.kind !== "halaqa") {
          return fail("هذا الإجراء للحلقات المفتوحة وحدها.");
        }
        var denied5 = hostOnly();
        if (denied5) return denied5;
        if (op === "halaqa-announce") {
          var announcement = label(args.text, 240);
          if (String(args.text || "").trim() && !announcement) {
            return fail("الإعلان بلا روابط أو أرقام تواصل.");
          }
          next = Object.assign({}, state,
            { announcement: announcement, announcementAt: Date.now() });
        } else {
          next = Object.assign({}, state, {
            description: label(args.description, 240),
            schedule: label(args.schedule, 80),
            level: label(args.level, 40),
            mode: label(args.mode, 40),
            audience: label(args.audience, 40),
            area: label(args.area, 60),
            capacity: args.capacity,
          });
        }
      } else if (op.indexOf("ask-") === 0) {
        if (args.kind !== "ask") {
          return fail("هذا الإجراء لقسم «اسأل حلقتك» وحده.");
        }
        var questions = (Array.isArray(state.questions)
          ? state.questions : []).map(function (q) {
            return { id: String(q.id || ""),
              memberId: Number(q.memberId) || 0,
              name: String(q.name || ""), text: String(q.text || ""),
              at: Number(q.at) || 0, closed: q.closed === true,
              votes: Array.isArray(q.votes) ? q.votes.map(Number) : [],
              answers: (Array.isArray(q.answers) ? q.answers : [])
                .map(function (a) {
                  return { id: String(a.id || ""),
                    memberId: Number(a.memberId) || 0,
                    name: String(a.name || ""),
                    text: String(a.text || ""),
                    at: Number(a.at) || 0,
                    accepted: a.accepted === true };
                }) };
          });
        var askText = function () {
          var text = cleanText(args.text).slice(0, 600);
          return text.length >= 3 && !hasContactInfo(text) ? text : "";
        };
        if (op === "ask-question") {
          var qText = askText();
          if (!qText) return fail("اكتب سؤالاً واضحاً بلا روابط أو أرقام تواصل.");
          if (questions.length >= 100) {
            return fail("امتلأت أسئلة هذه الغرفة (100).");
          }
          questions.unshift({ id: Date.now() + "-" + member.id,
            memberId: member.id, name: member.name, text: qText,
            at: Date.now(), closed: false, votes: [], answers: [] });
          next = Object.assign({}, state, { questions: questions });
        } else {
          var question = questions.find(function (q) {
            return q.id === args.questionId;
          });
          if (!question) return fail("لم يعد هذا السؤال موجوداً؛ حدّث الصفحة.");
          if (op === "ask-answer") {
            if (question.closed) {
              return fail("أُغلق هذا السؤال عن إجابات جديدة.");
            }
            var aText = askText();
            if (!aText) return fail("اكتب إجابة واضحة بلا روابط أو أرقام تواصل.");
            if (question.answers.length >= 100) {
              return fail("امتلأت إجابات هذا السؤال (100).");
            }
            question.answers.push({ id: Date.now() + "-" + member.id,
              memberId: member.id, name: member.name, text: aText,
              at: Date.now(), accepted: false });
          } else if (op === "ask-vote") {
            question.votes = question.votes.indexOf(member.id) >= 0
              ? question.votes.filter(function (id) {
                  return id !== member.id;
                })
              : question.votes.concat([member.id]);
          } else if (op === "ask-accept") {
            if (!isHost && question.memberId !== member.id) {
              return fail("اعتماد الإجابة لصاحب السؤال أو منشئ الغرفة.");
            }
            var answer = question.answers.find(function (a) {
              return a.id === args.answerId;
            });
            if (!answer) return fail("لم تعد هذه الإجابة موجودة.");
            var wasAccepted = answer.accepted;
            question.answers.forEach(function (a) {
              a.accepted = a.id === args.answerId && !wasAccepted;
            });
          } else {
            if (!isHost && question.memberId !== member.id) {
              return fail("إغلاق السؤال لصاحبه أو منشئ الغرفة.");
            }
            question.closed = !question.closed;
          }
          next = Object.assign({}, state, { questions: questions });
        }
      }
      if (!next) return fail("إجراء غير معروف.");
      room.state = next;
      room.version += 1;
      room.updatedAt = Date.now();
      room.expiresAt = Date.now() + 90 * 24 * 3600 * 1000;
      member.lastSeenAt = Date.now();
      saveState();
      return { room: sharedSnapshot(room, args.deviceKey), error: null };
    },
    listOpenHalaqas: function () {
      var s = loadState();
      s.sharedRooms = s.sharedRooms || {};
      var halaqas = Object.keys(s.sharedRooms)
        .map(function (k) { return s.sharedRooms[k]; })
        .filter(function (r) {
          return r.kind === "halaqa" && r.expiresAt > Date.now() &&
            r.state.status !== "closed";
        })
        .sort(function (a, b) { return b.updatedAt - a.updatedAt; })
        .slice(0, 100)
        .map(function (r) {
          var host = r.members.find(function (m) {
            return m.role === "host";
          });
          return { code: r.code, title: r.title,
            hostName: host ? host.name : "منشئ الحلقة",
            description: String(r.state.description || ""),
            schedule: String(r.state.schedule || ""),
            level: String(r.state.level || ""),
            mode: String(r.state.mode || ""),
            audience: String(r.state.audience || ""),
            area: String(r.state.area || ""),
            capacity: Math.min(100,
              Math.max(2, Number(r.state.capacity) || 30)),
            members: r.members.length,
            announcement: String(r.state.announcement || ""),
            updatedAt: r.updatedAt };
        });
      return { halaqas: halaqas, error: null };
    },
  };

  /* Nearby mosques / halal places from OpenStreetMap (Overpass). */
  async function nearby(args, kind) {
    var lat = Number(args.latitude), lon = Number(args.longitude);
    var radiusM = Math.round(Number(args.radiusKm || 5) * 1000);
    var filter = kind === "mosque"
      ? '["amenity"="place_of_worship"]["religion"="muslim"]'
      : '["diet:halal"]["amenity"~"^(restaurant|cafe|fast_food|food_court|ice_cream|bakery)$"]';
    var query = "[out:json][timeout:25];(node" + filter + "(around:" + radiusM + "," +
      lat + "," + lon + ");way" + filter + "(around:" + radiusM + "," + lat + "," + lon +
      ");relation" + filter + "(around:" + radiusM + "," + lat + "," + lon +
      "););out center tags 300;";
    var mirrors = [
      "https://overpass-api.de/api/interpreter",
      "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    ];
    /* Race the mirrors: the main Overpass instance is often at
       capacity while the mirror answers, and vice versa. */
    var controllers = [];
    var attemptMirror = async function (mirror) {
      var ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (ctrl) controllers.push(ctrl);
      var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 30000) : 0;
      try {
        var res = await origFetch(mirror, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: "data=" + encodeURIComponent(query),
          signal: ctrl ? ctrl.signal : undefined,
        });
        if (!res.ok) throw new Error("HTTP " + res.status);
        return await res.json();
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    var data = null;
    try {
      data = await Promise.any(mirrors.map(attemptMirror));
    } catch (e) {
      data = null;
    } finally {
      controllers.forEach(function (c) { try { c.abort(); } catch (e) {} });
    }
    var generic = /^(مسجد|جامع|مصلى|mosque|masjid|jami|jamia|prayer\s*hall|place_of_worship)$/i;
    if (!data || !Array.isArray(data.elements)) {
      return kind === "mosque"
        ? { mosques: [], cached: false, error: "تعذّر جلب المساجد القريبة الآن، تحقق من الاتصال وحاول مجدداً." }
        : { places: [], cached: false, error: "تعذّر جلب الأماكن القريبة الآن، تحقق من الاتصال وحاول مجدداً." };
    }
    var cap = function (v, max) {
      return typeof v === "string" ? v.trim().slice(0, max) : "";
    };
    var rows = data.elements.map(function (el) {
      var tags = el.tags || {};
      var elLat = Number(el.lat != null ? el.lat : el.center && el.center.lat);
      var elLon = Number(el.lon != null ? el.lon : el.center && el.center.lon);
      if (!isFinite(elLat) || !isFinite(elLon)) return null;
      var name = cap(tags["name:ar"] || tags.name || "", 120);
      var named = !!name && !generic.test(name);
      var district = cap(tags["addr:district"] || tags["addr:suburb"] || "", 80);
      var street = cap(tags["addr:street"] || "", 80);
      var city = cap(tags["addr:city"] || "", 80);
      var location = [district ? "حي " + district : "", street, city]
        .filter(Boolean).join(" · ");
      var address = [cap(tags["addr:housenumber"] || "", 20), street, district, city]
        .filter(Boolean).join("، ");
      var db = distanceBearing(lat, lon, elLat, elLon);
      var base = {
        id: String(el.type || "node") + "/" + String(el.id || 0),
        name: named ? name : "",
        named: named,
        location: location,
        latitude: elLat, longitude: elLon,
        distanceKm: Math.round(db.distanceKm * 100) / 100,
        bearing: Math.round(db.bearing),
        openingHours: cap(tags.opening_hours || "", 200),
        phone: cap(tags.phone || tags["contact:phone"] || "", 40),
        website: /^https?:\/\//.test(String(tags.website || tags["contact:website"] || ""))
          ? cap(tags.website || tags["contact:website"], 500) : "",
        address: address.slice(0, 200),
        wheelchair: cap(tags.wheelchair || "", 40),
      };
      if (kind === "mosque") {
        base.capacity = cap(tags.capacity || "", 20);
      } else {
        base.kind = cap(tags.amenity || "", 60);
        base.cuisine = cap(tags.cuisine || "", 120);
        base.halal = cap(tags["diet:halal"] || "", 20);
      }
      return base;
    }).filter(Boolean);
    rows.sort(function (a, b) {
      if (a.named !== b.named) return a.named ? -1 : 1;
      return a.distanceKm - b.distanceKm;
    });
    rows = rows.slice(0, 80);
    if (kind === "mosque") {
      return { mosques: rows, cached: false,
        error: rows.length ? null : "لم تظهر مساجد مسجلة في الخريطة حول هذا الموضع ضمن النطاق." };
    }
    return { places: rows, cached: false,
      error: rows.length ? null : "لم تظهر أماكن حلال مسجلة في الخريطة حول هذا الموضع ضمن النطاق." };
  }

  /* ---------- fetch interception ---------- */
  function jsonResponse(data) {
    return new Response(JSON.stringify({ data: data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  window.fetch = function (input, init) {
    var url = "";
    try {
      url = typeof input === "string" ? input
        : input && typeof input.url === "string" ? input.url : String(input || "");
    } catch (e) { url = ""; }
    var path = url.split("?")[0].split("#")[0];
    if (/\/actions$/.test(path) || path === "./actions" || path === "actions") {
      return (async function () {
        var body = init && init.body;
        if (!body && input && typeof input.clone === "function") {
          try { body = await input.clone().text(); } catch (e) { body = null; }
        }
        var parsed = {};
        try { parsed = JSON.parse(String(body || "{}")); } catch (e) { parsed = {}; }
        var handler = actions[parsed.action];
        if (!handler) {
          return new Response(JSON.stringify({ error: "unknown action" }), {
            status: 404, headers: { "content-type": "application/json" },
          });
        }
        var data = await handler(parsed.args || {});
        return jsonResponse(data);
      })();
    }
    if (url.indexOf("net-check=") >= 0 && window.location.protocol === "file:") {
      return Promise.resolve(new Response(null, { status: 200 }));
    }
    return origFetch(input, init);
  };

  /* Small trial note inside «عن التطبيق» only. */
  function addAboutNote() {
    var btn = document.querySelector('button[aria-label="الإصدار 1.0.0"]');
    if (!btn || btn.dataset.aneesTrialNote) return;
    btn.dataset.aneesTrialNote = "1";
    var p = document.createElement("p");
    p.style.cssText = "font-size:12px;line-height:1.8;opacity:.85;text-align:center";
    p.textContent =
      "النسخة التجريبية: الأقسام والمحتوى المدمج يعملان دون إنترنت، " +
      "والتلاوات والإذاعات والبث وصفحات المصحف والبحث والمساجد القريبة وسعر الذهب تحتاج اتصالاً. " +
      "مشاركات الدعاء والتدبر ومجموعات الورد والغرف الحية والحلقات المفتوحة تظهر على جهازك في هذه النسخة، " +
      "والسؤال بالمصادر يعرض الآيات المسترجعة. الأذان والتنبيهات أثناء فتح التطبيق.";
    btn.parentNode.insertBefore(p, btn);
  }
  document.addEventListener("DOMContentLoaded", function () {
    try {
      var observer = new MutationObserver(function () { addAboutNote(); });
      observer.observe(document.body, { childList: true, subtree: true });
      addAboutNote();
    } catch (e) { /* note is optional */ }
  });
})();

