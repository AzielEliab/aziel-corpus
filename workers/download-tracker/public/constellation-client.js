"use strict";
(function () {
  var svg = document.getElementById("constellation");
  var board = document.getElementById("constellation-board");
  if (!svg || !board) return;

  var vb = readBox(svg.getAttribute("viewBox"));
  var full = readBox(svg.getAttribute("data-full"));
  if (!full.w) full = { x: vb.x, y: vb.y, w: vb.w, h: vb.h };
  var pointers = new Map();
  var drag = null;
  var pinch = null;
  var selectedId = "";
  var moved = 0;

  function readBox(value) {
    var p = String(value || "").trim().split(/[\s,]+/).map(Number);
    return {
      x: Number.isFinite(p[0]) ? p[0] : 0,
      y: Number.isFinite(p[1]) ? p[1] : 0,
      w: Number.isFinite(p[2]) && p[2] > 0 ? p[2] : 640,
      h: Number.isFinite(p[3]) && p[3] > 0 ? p[3] : 420,
    };
  }

  function apply() {
    svg.setAttribute("viewBox", vb.x + " " + vb.y + " " + vb.w + " " + vb.h);
    var gate = Number(svg.getAttribute("data-overview-width")) || 0;
    svg.classList.toggle("is-overview", gate > 0 && vb.w >= gate - 0.5);
    sizeLabels();
  }

  function sizeLabels() {
    var rect = svg.getBoundingClientRect();
    var unit = vb.w / Math.max(rect.width, 1);
    var texts = svg.querySelectorAll("text");
    for (var i = 0; i < texts.length; i++) {
      var text = texts[i];
      var hub = text.classList.contains("constellation-label-hub");
      text.setAttribute("font-size", String((hub ? 14 : 12) * unit));
    }
  }

  function zoomAt(clientX, clientY, factor) {
    var rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    var px = (clientX - rect.left) / rect.width;
    var py = (clientY - rect.top) / rect.height;
    var nextW = clamp(vb.w / factor, full.w / 14, full.w * 1.35);
    var nextH = clamp(vb.h / factor, full.h / 14, full.h * 1.35);
    var worldX = vb.x + px * vb.w;
    var worldY = vb.y + py * vb.h;
    vb.w = nextW;
    vb.h = nextH;
    vb.x = worldX - px * vb.w;
    vb.y = worldY - py * vb.h;
    apply();
  }

  function zoomCenter(factor) {
    var rect = svg.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, factor);
  }

  function clamp(n, min, max) {
    return Math.max(min, Math.min(max, n));
  }

  function frame(x, y, w, h) {
    vb.x = x;
    vb.y = y;
    vb.w = Math.max(w, 80);
    vb.h = Math.max(h, 80);
    apply();
  }

  function fitAll() {
    frame(full.x, full.y, full.w, full.h);
  }

  function nodeById(id) {
    var nodes = svg.querySelectorAll("a.constellation-node");
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].getAttribute("data-id") === id) return nodes[i];
    }
    return null;
  }

  function nearest(clientX, clientY) {
    var nodes = svg.querySelectorAll("a.constellation-node");
    var best = null;
    var bestD = 36 * 36;
    for (var i = 0; i < nodes.length; i++) {
      var rect = nodes[i].querySelector("circle");
      if (!rect) continue;
      var box = rect.getBoundingClientRect();
      var cx = box.left + box.width / 2;
      var cy = box.top + box.height / 2;
      var dx = cx - clientX;
      var dy = cy - clientY;
      var d = dx * dx + dy * dy;
      if (d < bestD) {
        best = nodes[i];
        bestD = d;
      }
    }
    return best;
  }

  function edgesOf(id) {
    var lines = svg.querySelectorAll("line.constellation-edge");
    var out = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      if (line.getAttribute("data-source") === id || line.getAttribute("data-target") === id) out.push(line);
    }
    return out;
  }

  function clearFocus() {
    svg.classList.remove("is-focus");
    var on = svg.querySelectorAll(".is-on");
    for (var i = 0; i < on.length; i++) on[i].classList.remove("is-on");
  }

  function select(node, scroll) {
    if (!node) return;
    var id = node.getAttribute("data-id") || "";
    selectedId = id;
    clearFocus();
    svg.classList.add("is-focus");
    node.classList.add("is-on");
    var lines = edgesOf(id);
    var neighborIds = {};
    for (var i = 0; i < lines.length; i++) {
      lines[i].classList.add("is-on");
      var other = lines[i].getAttribute("data-source") === id ? lines[i].getAttribute("data-target") : lines[i].getAttribute("data-source");
      var otherNode = nodeById(other);
      if (otherNode) {
        otherNode.classList.add("is-on");
        neighborIds[other] = lines[i];
      }
    }
    paintDetail(node, neighborIds);
    if (scroll) {
      var panel = document.getElementById("constellation-detail");
      if (panel && panel.scrollIntoView) panel.scrollIntoView({ block: "nearest" });
    }
  }

  function paintDetail(node, neighborIds) {
    var title = document.getElementById("constellation-detail-title");
    var kind = document.getElementById("constellation-detail-kind");
    var open = document.getElementById("constellation-detail-open");
    var links = document.getElementById("constellation-detail-links");
    if (title) title.textContent = node.getAttribute("data-label") || "Record";
    var nodeKind = node.getAttribute("data-kind") || "record";
    var kindWord = nodeKind === "domain" ? "shared domain" : nodeKind === "subject" ? "shared subject" : nodeKind === "tag" ? "shared tag" : "record";
    if (kind) {
      kind.textContent = nodeKind === "record"
        ? "Filed record. Lines below are shared fields, the same paths the tree uses."
        : "Hub for a " + kindWord + ". The records below share this filed field.";
    }
    if (open) {
      open.textContent = "";
      var href = node.getAttribute("data-href") || node.getAttribute("href") || "";
      if (href) {
        var a = document.createElement("a");
        a.className = "button";
        a.href = href;
        a.textContent = nodeKind === "record" ? "Open record" : "Open in search";
        open.appendChild(a);
      }
    }
    if (!links) return;
    links.textContent = "";
    var rows = connectedRecords(node, neighborIds);
    if (!rows.length) {
      var empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "No other filed record shares a domain, subject, or tag with this dot.";
      links.appendChild(empty);
      return;
    }
    var list = document.createElement("ul");
    list.className = "constellation-links";
    var shown = rows.slice(0, 48);
    for (var i = 0; i < shown.length; i++) {
      var item = document.createElement("li");
      var link = document.createElement("a");
      link.href = shown[i].href;
      link.setAttribute("data-focus", shown[i].id);
      link.textContent = shown[i].label;
      var note = document.createElement("span");
      note.className = "muted";
      note.textContent = " · " + shown[i].kind;
      item.appendChild(link);
      item.appendChild(note);
      list.appendChild(item);
    }
    links.appendChild(list);
    if (rows.length > shown.length) {
      var more = document.createElement("p");
      more.className = "muted";
      more.textContent = (rows.length - shown.length) + " more share a field with this dot on the board.";
      links.appendChild(more);
    }
  }

  function connectedRecords(node, neighborIds) {
    var nodeKind = node.getAttribute("data-kind");
    var out = [];
    var seen = {};
    if (nodeKind === "record") {
      var keys = Object.keys(neighborIds);
      for (var i = 0; i < keys.length; i++) {
        var hub = nodeById(keys[i]);
        if (!hub) continue;
        var via = hub.getAttribute("data-kind");
        var word = via === "domain" ? "shared domain" : via === "subject" ? "shared subject" : via === "tag" ? "shared tag" : "shared field";
        var viaLabel = hub.getAttribute("data-label") || "";
        var members = edgesOf(keys[i]);
        for (var j = 0; j < members.length; j++) {
          var rid = members[j].getAttribute("data-source");
          if (!rid || rid === node.getAttribute("data-id")) continue;
          var rec = nodeById(rid);
          if (!rec || rec.getAttribute("data-kind") !== "record") continue;
          var token = rid + "|" + word;
          if (seen[token]) continue;
          seen[token] = true;
          out.push({
            id: rid,
            href: rec.getAttribute("data-href") || rec.getAttribute("href") || "#",
            label: rec.getAttribute("data-label") || rid,
            kind: word + (viaLabel ? ": " + viaLabel : ""),
          });
        }
      }
      return out;
    }
    var id = node.getAttribute("data-id");
    var lines = edgesOf(id);
    var wordHub = nodeKind === "domain" ? "shared domain" : nodeKind === "subject" ? "shared subject" : "shared tag";
    for (var k = 0; k < lines.length; k++) {
      var source = lines[k].getAttribute("data-source");
      var recNode = nodeById(source);
      if (!recNode || recNode.getAttribute("data-kind") !== "record") continue;
      if (seen[source]) continue;
      seen[source] = true;
      out.push({
        id: source,
        href: recNode.getAttribute("data-href") || recNode.getAttribute("href") || "#",
        label: recNode.getAttribute("data-label") || source,
        kind: wordHub,
      });
    }
    return out;
  }

  function openNode(node) {
    var href = node && (node.getAttribute("data-href") || node.getAttribute("href"));
    if (href) window.location.href = href;
  }

  svg.addEventListener("pointerdown", function (event) {
    if (event.button !== 0) return;
    svg.setPointerCapture(event.pointerId);
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    moved = 0;
    if (pointers.size === 1) {
      drag = { x: event.clientX, y: event.clientY, ox: vb.x, oy: vb.y, armed: selectedId };
      pinch = null;
    } else if (pointers.size === 2) {
      drag = null;
      pinch = { dist: pairDist(), mid: pairMid() };
    }
  });

  svg.addEventListener("pointermove", function (event) {
    if (!pointers.has(event.pointerId)) return;
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2) {
      var dist = pairDist();
      var mid = pairMid();
      if (pinch && pinch.dist > 0 && dist > 0) zoomAt(mid.x, mid.y, dist / pinch.dist);
      pinch = { dist: dist, mid: mid };
      drag = null;
      moved = 40;
      return;
    }
    if (!drag) return;
    var dx = event.clientX - drag.x;
    var dy = event.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > moved) moved = Math.abs(dx) + Math.abs(dy);
    var rect = svg.getBoundingClientRect();
    vb.x = drag.ox - dx * (vb.w / Math.max(rect.width, 1));
    vb.y = drag.oy - dy * (vb.h / Math.max(rect.height, 1));
    apply();
  });

  function endPointer(event) {
    var wasDrag = drag;
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) {
      if (wasDrag && moved < 10) {
        var node = nearest(event.clientX, event.clientY);
        if (node && wasDrag.armed && node.getAttribute("data-id") === wasDrag.armed) openNode(node);
        else if (node) select(node, true);
      }
      drag = null;
    }
  }

  svg.addEventListener("pointerup", endPointer);
  svg.addEventListener("pointercancel", endPointer);

  svg.addEventListener("click", function (event) {
    var link = event.target && event.target.closest ? event.target.closest("a") : null;
    if (!link || !svg.contains(link)) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1) return;
    event.preventDefault();
  });

  svg.addEventListener("wheel", function (event) {
    event.preventDefault();
    zoomAt(event.clientX, event.clientY, event.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  var zoomIn = document.getElementById("constellation-zoom-in");
  var zoomOut = document.getElementById("constellation-zoom-out");
  var fit = document.getElementById("constellation-fit");
  if (zoomIn) zoomIn.addEventListener("click", function () { zoomCenter(1.25); });
  if (zoomOut) zoomOut.addEventListener("click", function () { zoomCenter(1 / 1.25); });
  if (fit) fit.addEventListener("click", fitAll);

  var jumps = document.querySelector(".constellation-jumps");
  if (jumps) {
    jumps.addEventListener("click", function (event) {
      var button = event.target && event.target.closest ? event.target.closest("button") : null;
      if (!button || !jumps.contains(button)) return;
      var id = button.getAttribute("data-cluster") || "";
      var box = null;
      var rects = svg.querySelectorAll("rect.constellation-cluster");
      for (var i = 0; i < rects.length; i++) {
        if (rects[i].getAttribute("data-cluster") === id) box = rects[i];
      }
      if (box) {
        frame(Number(box.getAttribute("x")) - 24, Number(box.getAttribute("y")) - 24, Number(box.getAttribute("width")) + 48, Number(box.getAttribute("height")) + 48);
      }
      var hub = nodeById(id);
      if (hub) select(hub, true);
    });
  }

  var detail = document.getElementById("constellation-detail");
  if (detail) {
    detail.addEventListener("click", function (event) {
      var link = event.target && event.target.closest ? event.target.closest("a[data-focus]") : null;
      if (!link) return;
      var node = nodeById(link.getAttribute("data-focus") || "");
      if (!node) return;
      event.preventDefault();
      var circle = node.querySelector("circle");
      if (circle) {
        var cx = Number(circle.getAttribute("cx"));
        var cy = Number(circle.getAttribute("cy"));
        frame(cx - vb.w / 2, cy - vb.h / 2, vb.w, vb.h);
      }
      select(node, false);
    });
  }

  window.addEventListener("keydown", function (event) {
    if (!board.contains(document.activeElement) && document.activeElement !== document.body) return;
    if (event.key === "+" || event.key === "=") zoomCenter(1.2);
    else if (event.key === "-" || event.key === "_") zoomCenter(1 / 1.2);
    else if (event.key === "0") fitAll();
    else if (event.key === "Enter" && selectedId) openNode(nodeById(selectedId));
    else if (event.key === "ArrowLeft") { vb.x -= vb.w * 0.08; apply(); }
    else if (event.key === "ArrowRight") { vb.x += vb.w * 0.08; apply(); }
    else if (event.key === "ArrowUp") { vb.y -= vb.h * 0.08; apply(); }
    else if (event.key === "ArrowDown") { vb.y += vb.h * 0.08; apply(); }
    else return;
    event.preventDefault();
  });

  window.addEventListener("resize", sizeLabels);

  function pairDist() {
    var pts = [];
    pointers.forEach(function (p) { pts.push(p); });
    if (pts.length < 2) return 0;
    return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
  }

  function pairMid() {
    var pts = [];
    pointers.forEach(function (p) { pts.push(p); });
    return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 };
  }

  apply();
})();
