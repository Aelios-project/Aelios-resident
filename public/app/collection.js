// 收藏: the pictures and files of the chat that she keeps. They are in Aelios (src/resident/collection-service.ts), which
// is also asked whether one is kept already. The star is on a picture seen large and on a file's own page; the page 收藏
// lists them as stamps, above the voices she kept (app/voice.js). What is written on their backs is written in Aelios.
function residentCollectionPage() {
  // Each look at a picture or a file, and each ask for the list, so only the latest one's answer is shown.
  var looks = 0;
  var lists = 0;
  // Pictures that would not be made small: not tried again until the page is opened anew.
  var notSmall = {};
  var THUMB_MAX = 60000;
  // A larger one is not taken apart just for its stamp: a phone's page has only so much memory.
  var SMALL_FROM_MAX = 8 * 1024 * 1024;
  var SHOWN = /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/;

  function noStar() { return { ref: null, item: '', ready: false, busy: false, at: 0, name: '', note: '' }; }
  function noList() { return { loaded: false, busy: false, ready: false, items: [], next: null, opening: '' }; }

  function localDay(at) {
    var day = at ? new Date(at) : new Date();
    var pad = function (n) { return String(n).padStart(2, '0'); };
    return day.getFullYear() + '-' + pad(day.getMonth() + 1) + '-' + pad(day.getDate());
  }

  // The picture made small, for the stamp. Without one Aelios and this page draw a face for it.
  async function smallOf(url) {
    try {
      var image = new Image();
      image.src = url;
      await image.decode();
      var width = image.naturalWidth;
      var height = image.naturalHeight;
      for (var side of [420, 320, 220]) {
        var scale = Math.min(1, side / Math.max(width, height));
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        var at = canvas.getContext('2d');
        at.fillStyle = '#fff';
        at.fillRect(0, 0, canvas.width, canvas.height);
        at.drawImage(image, 0, 0, canvas.width, canvas.height);
        var thumb = canvas.toDataURL('image/webp', 0.78);
        // A browser that cannot write webp gives a png instead, without a word.
        if (thumb.indexOf('data:image/webp') !== 0) thumb = canvas.toDataURL('image/jpeg', 0.78);
        if (thumb.length <= THUMB_MAX) return { thumb: thumb, width: width, height: height };
      }
    } catch (error) {}
    return null;
  }

  return {
    // The star of what is on the screen. ready: there is a place to keep it; item: its id there, once kept.
    star: noStar(),
    collected: noList(),
    resetCollected() {
      lists += 1;
      this.collected = noList();
      this.closePicture();
    },

    // ---- a picture seen large ----
    // `ref` says where it is in the chat ({ message, n } or { key }); one that cannot be kept has none.
    showPicture(url, ref, at) {
      if (!url) return;
      this.lightbox = url;
      if (ref) this.lookForStar(ref, at);
    },
    closePicture() {
      this.lightbox = '';
      this.dropStar();
    },

    // ---- the star ----
    dropStar() {
      looks += 1;
      this.star = noStar();
    },
    async lookForStar(ref, at, name) {
      this.dropStar();
      if (!this.aelios) return;
      var look = looks;
      this.star = Object.assign(noStar(), { ref: ref, at: at || 0, name: name || '' });
      try {
        var state = await this.api('/web/collection/state?' + new URLSearchParams(ref));
        if (look === looks) Object.assign(this.star, { ready: state.ready, item: state.item, note: state.note || '' });
      } catch (error) {
        // No star then: it was opened to be looked at.
      }
    },
    async toggleStar() {
      var star = this.star;
      if (!star.ready || star.busy) return;
      if (star.item && !confirm('取消收藏' + (star.name ? '「' + star.name + '」' : '') + '？收藏中的原件' + (star.note ? '和背面的文字' : '') + '会一并删除，无法恢复。')) return;
      star.busy = true;
      try {
        if (star.item) {
          var item = star.item;
          await this.api('/web/collection/let-go', { method: 'POST', body: { item: item } });
          Object.assign(star, { item: '', note: '' });
          this.collected.items = this.collected.items.filter(function (other) { return other.id !== item; });
          // One fewer before the place the next page starts from.
          if (this.collected.next) this.collected.next -= 1;
          this.notify('已取消收藏');
          // Opened from the list, there is nothing left of it to look at.
          if (!star.ref && this.star === star) this.leaveCollected();
        } else {
          var small = this.lightbox ? await smallOf(this.lightbox) : null;
          var kept = await this.api('/web/collection/keep', { method: 'POST', body: Object.assign({ date: localDay(star.at), name: star.name, small: small }, star.ref) });
          star.item = kept.item;
          this.notify('已收藏');
        }
      } catch (error) {
        if (!error.moved) this.notify(error.message);
      } finally {
        star.busy = false;
      }
    },
    leaveCollected() {
      if (this.lightbox) this.closePicture();
      else if (this.view === 'file') this.goBack();
    },

    // ---- the page 收藏 ----
    openCollection() {
      this.loadCollected();
      // Whether the resident may keep things too (允许住户收藏).
      if (!this.field('COLLECT')) this.loadConfig();
      return this.openKept();
    },
    async loadCollected(more) {
      if (more && (this.collected.busy || !this.collected.next)) return;
      var ask = ++lists;
      var list = this.collected;
      if (!this.aelios) { this.collected = Object.assign(noList(), { loaded: true }); return; }
      list.busy = true;
      try {
        var data = await this.api('/web/collection' + (more ? '?offset=' + list.next : ''));
        if (ask !== lists) return;
        // What is on the page stays there until the answer comes, and when none does.
        var before = more ? list.items : [];
        var had = before.map(function (item) { return item.id; });
        list.items = before.concat(data.items.filter(function (item) { return had.indexOf(item.id) < 0; }));
        list.next = data.next;
        list.ready = data.ready;
        list.loaded = true;
        this.fillSmall(list, ask);
      } catch (error) {
        if (ask === lists && !error.moved) this.notify(error.message);
      } finally {
        if (ask === lists) list.busy = false;
      }
    },
    // The pictures the resident kept have no small one yet: nothing on the server draws. Made here, one by one, and saved.
    async fillSmall(list, ask) {
      for (var item of list.items.filter(function (one) { return !one.thumb && SHOWN.test(one.type) && one.size <= SMALL_FROM_MAX && !notSmall[one.id]; }).slice(0, 6)) {
        try {
          var small = await smallOf(await this.collectedLink(item.id));
          if (ask !== lists) return;
          if (!small) { notSmall[item.id] = true; continue; }
          await this.api('/web/collection/small', { method: 'POST', body: Object.assign({ item: item.id }, small) });
          if (ask === lists) Object.assign(item, small);
        } catch (error) { return; }
      }
    },
    // An address that opens this one file for some hours, for what cannot send the web key.
    async collectedLink(item) {
      var given = await this.api('/web/collection/ticket?item=' + item);
      return this.residentPath('/web/collection/open?item=' + item + '&ticket=' + given.ticket);
    },
    async openCollected(item) {
      var list = this.collected;
      if (list.opening) return;
      // What was put in on Aelios' own page is let go there: it may be the only one there is.
      var star = { item: item.here ? item.id : '', ready: item.here, name: item.name, note: item.note };
      if (!SHOWN.test(item.type)) {
        this.view = 'file';
        var seen = this.viewFile({ path: item.name, item: item.id, size: item.size });
        this.star = Object.assign(noStar(), star);
        return seen;
      }
      list.opening = item.id;
      try {
        var link = await this.collectedLink(item.id);
        if (this.view !== 'kept' || this.collected !== list) return;
        this.closePicture();
        this.lightbox = link;
        this.star = Object.assign(noStar(), star);
      } catch (error) {
        if (!error.moved) this.notify(error.message);
      } finally {
        list.opening = '';
      }
    },

    // ---- a stamp ----
    // As wide as its picture is; very tall and very wide ones are drawn in a little. What has no picture stands upright.
    stampStyle(item) {
      var ratio = item.thumb && item.width && item.height ? item.width / item.height : 0.78;
      ratio = Math.max(0.62, Math.min(2.5, ratio));
      var height = ratio < 0.95 ? 116 : ratio < 1.2 ? 104 : ratio < 1.9 ? 92 : 84;
      return { '--r': ratio.toFixed(3), '--sh': height + 'px', '--tilt': (parseInt(item.id.slice(-2), 16) % 27 - 13) / 10 + 'deg' };
    },
    stampExt(item) {
      var found = String(item.name).match(/\.([A-Za-z0-9]{1,5})$/);
      return found ? found[1].toUpperCase() : '';
    },
    stampName(item) { return String(item.name).replace(/\.[A-Za-z0-9]{1,5}$/, ''); },
    stampKind(item) {
      var kind = String(item.type).split('/')[0];
      return kind === 'image' || kind === 'video' || kind === 'audio' ? kind : 'doc';
    }
  };
}
