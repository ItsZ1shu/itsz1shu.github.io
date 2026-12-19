/*
 * Small progressive-enhancement layer for the whole site:
 *  - glass header after scrolling
 *  - gentle reveal for content that starts below the fold
 * Everything stays visible without JavaScript.
 */

(function () {
    "use strict";

    var header = document.querySelector("[data-site-header]");

    function updateHeader() {
        if (!header) {
            return;
        }
        header.classList.toggle("is-scrolled", window.scrollY > 24);
    }

    updateHeader();
    window.addEventListener("scroll", updateHeader, { passive: true });

    var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion || !("IntersectionObserver" in window)) {
        return;
    }

    var items = Array.prototype.slice.call(document.querySelectorAll("[data-reveal]"));
    var pending = items.filter(function (item) {
        var rect = item.getBoundingClientRect();
        return rect.top >= window.innerHeight * 0.92 && rect.bottom > 0;
    });

    if (!pending.length) {
        return;
    }

    var observer = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
            if (!entry.isIntersecting) {
                return;
            }
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
        });
    }, {
        rootMargin: "0px 0px -7% 0px",
        threshold: 0.06
    });

    pending.forEach(function (item) {
        item.classList.add("reveal-pending");
        observer.observe(item);
    });
})();
