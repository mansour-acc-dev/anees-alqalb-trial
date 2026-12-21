/* «أنيس القلب» — تشغيل النسخة التجريبية: تجميع أجزاء التطبيق
   وتشغيلها كوحدة واحدة كما بُنيت. */
(function () {
  "use strict";
  window.__aneesAppUrl = new URL("./index.html", window.location.href).href;
  var parts = window.__aneesChunks || [];
  window.__aneesChunks = [];
  var code = parts.join("");
  parts = null;
  var url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  code = null;
  import(url).catch(function (err) {
    var root = document.querySelector("[data-anees-app-root]");
    if (root) {
      root.innerHTML =
        '<div dir="rtl" style="font-family:system-ui,sans-serif;padding:2rem 1.25rem;text-align:center;color:#14231b">' +
        "<h1 style=\"font-size:1.25rem\">تعذّر تشغيل النسخة التجريبية</h1>" +
        "<p>حدّث الصفحة، وتأكد من الاتصال، ثم حاول مرة أخرى.</p></div>";
    }
    if (window.console) console.error(err);
  });
})();
