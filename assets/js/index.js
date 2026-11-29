jQuery('#qrcodeCanvas').qrcode({
  text: "http://jetienne.com/"
});

Dropzone.autoDiscover = false;

function getExtention(fname) {
  return fname.slice((fname.lastIndexOf(".") - 1 >>> 0) + 2);
}

// One list per media kind: the icon, the thumbnail and the click handler all
// consult these, so adding an extension cannot make them disagree.
var imageExtensions = ['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg', 'avif', 'tiff'];
var videoExtensions = ['mp4', 'webm', 'ogg', 'mov', 'avi', 'mkv'];
// Text formats the online editor can round-trip through a textarea. Binary
// files stay read-only so a save cannot silently corrupt them.
var editableExtensions = ['txt', 'md', 'go', 'js', 'ts', 'json', 'yml', 'yaml', 'html', 'css', 'py', 'sh', 'conf', 'log', 'csv', 'ini'];

function hasExtension(name, extensions) {
  return extensions.indexOf(getExtention(name).toLowerCase()) !== -1;
}

function pathJoin(parts, sep) {
  var separator = sep || '/';
  var replace = new RegExp(separator + '{1,}', 'g');
  return parts.join(separator).replace(replace, separator);
}

function getQueryString(name) {
  var reg = new RegExp("(^|&)" + name + "=([^&]*)(&|$)");
  var r = decodeURI(window.location.search).substr(1).match(reg);
  if (r != null) return r[2].replace(/\+/g, ' ');
  return null;
}

function checkPathNameLegal(name) {
  var reg = new RegExp("[\\/:*<>|]");
  var r = name.match(reg)
  return r == null;
}

// Sorting state is shared by the table headers and the toolbar button group,
// and persisted in localStorage so the chosen order survives a reload.
var sortKeys = ['name', 'size', 'type', 'mtime'];
var sortDefaults = { name: 'asc', size: 'desc', type: 'asc', mtime: 'desc' };
var sortStorageKey = 'gohttpserver-sort';

function loadSortPref() {
  var pref = { key: 'mtime', dir: 'desc' };
  try {
    var stored = JSON.parse(window.localStorage.getItem(sortStorageKey));
    if (stored && sortKeys.indexOf(stored.key) !== -1) {
      pref.key = stored.key;
    }
    if (stored && (stored.dir == 'asc' || stored.dir == 'desc')) {
      pref.dir = stored.dir;
    }
  } catch (e) {
    // localStorage throws in private mode, or holds corrupted JSON: keep defaults.
  }
  return pref;
}

// localeCompare with numeric: true puts "2" before "10" and sensitivity: 'base'
// ignores case; the raw-string tiebreak keeps the order deterministic because
// the server sends the list out of a Go map, so every equal pair would
// otherwise come back in a random order on each load.
function compareNames(a, b) {
  var r = a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  if (r === 0 && a !== b) {
    r = a < b ? -1 : 1;
  }
  return r;
}

var sortPref = loadSortPref();

function showErrorMessage(jqXHR) {
  let errMsg = jqXHR.getResponseHeader("x-auth-authentication-message")
  if (errMsg == null) {
    errMsg = jqXHR.responseText
  }
  alert(String(jqXHR.status).concat(":", errMsg));
  console.error(errMsg)
}

var vm = new Vue({
  el: "#app",
  data: {
    user: {
      email: "",
      name: "",
    },
    location: window.location,
    breadcrumb: [],
    showHidden: false,
    previewMode: false,
    preview: {
      filename: '',
      filetype: '',
      filesize: 0,
      contentHTML: '',
    },
    version: "loading",
    mtimeTypeFromNow: false, // or fromNow
    auth: {},
    search: getQueryString("search"),
    page: 1,
    pageSize: 100,
    pageSizeOptions: [50, 100, 200],
    sortKey: sortPref.key,
    sortDir: sortPref.dir,
    files: [{
      name: "loading ...",
      path: "",
      size: "...",
      type: "dir",
    }],
    myDropzone: null,
  },
  computed: {
    computedFiles: function () {
      var that = this;
      that.preview.filename = null;

      var files = this.files.filter(function (f) {
        if (f.name == 'README.md') {
          that.preview.filename = f.name;
        }
        if (!that.showHidden && f.name.slice(0, 1) === '.') {
          return false;
        }
        return true;
      });
      // console.log(this.previewFile)
      if (this.preview.filename) {
        var name = this.preview.filename; // For now only README.md
        console.log(pathJoin([location.pathname, 'README.md']))
        $.ajax({
          url: pathJoin([location.pathname, 'README.md']),
          method: 'GET',
          success: function (res) {
            var converter = new showdown.Converter({
              // Disable raw HTML passthrough so uploaded README.md cannot inject scripts.
              noHTML: true,
              tables: true,
              omitExtraWLInCodeBlocks: true,
              parseImgDimensions: true,
              simplifiedAutoLink: true,
              literalMidWordUnderscores: true,
              tasklists: true,
              ghCodeBlocks: true,
              smoothLivePreview: true,
              simplifiedAutoLink: true,
              strikethrough: true,
            });

            var html = converter.makeHtml(res);
            that.preview.contentHTML = html;
          },
          error: function (err) {
            console.log(err)
          }
        })
      }

      return this.sortFiles(files);
    },
    totalPages: function () {
      return Math.max(1, Math.ceil(this.computedFiles.length / this.pageSize));
    },
    pagedFiles: function () {
      var start = (this.page - 1) * this.pageSize;
      return this.computedFiles.slice(start, start + this.pageSize);
    },
  },
  watch: {
    // Keep the current page in range, e.g. after the last item of a page was deleted.
    computedFiles: function () {
      this.clampPage();
    },
    pageSize: function () {
      this.page = 1;
    },
    showHidden: function () {
      this.page = 1;
    },
    sortKey: function () {
      this.persistSort();
    },
    sortDir: function () {
      this.persistSort();
    },
  },
  created: function () {
    $.ajax({
      url: "/-/user",
      method: "get",
      dataType: "json",
      success: function (ret) {
        if (ret) {
          this.user.email = ret.email;
          this.user.name = ret.name;
        }
      }.bind(this)
    })
    this.myDropzone = new Dropzone("#upload-form", {
      paramName: "file",
      maxFilesize: 10240,
      addRemoveLinks: true,
      init: function () {
        this.on("uploadprogress", function (file, progress) {
          // console.log("File progress", progress);
        });
        this.on("complete", function (file) {
          console.log("reload file list")
          loadFileList()
        })
      }
    });
  },
  methods: {
    getEncodePath: function (filepath) {
      return pathJoin([location.pathname].concat(filepath.split("/").map(v => encodeURIComponent(v))))
    },
    formatTime: function (timestamp) {
      var m = moment(timestamp);
      if (this.mtimeTypeFromNow) {
        return m.fromNow();
      }
      return m.format('YYYY-MM-DD HH:mm:ss');
    },
    toggleHidden: function () {
      this.showHidden = !this.showHidden;
    },
    // Clicking the active column flips the direction; switching columns starts
    // from the direction that reads naturally (A→Z for names, newest/biggest
    // first for time and size). Headers and toolbar buttons share this.
    sortBy: function (key) {
      if (key == this.sortKey) {
        this.toggleSortDir();
        return;
      }
      this.sortKey = key;
      this.sortDir = sortDefaults[key] || 'asc';
    },
    toggleSortDir: function () {
      this.sortDir = this.sortDir == 'asc' ? 'desc' : 'asc';
    },
    sortIcon: function (key) {
      if (key != this.sortKey) {
        return 'fa-sort';
      }
      return this.sortDir == 'asc' ? 'fa-sort-asc' : 'fa-sort-desc';
    },
    ariaSort: function (key) {
      if (key != this.sortKey) {
        return 'none';
      }
      return this.sortDir == 'asc' ? 'ascending' : 'descending';
    },
    persistSort: function () {
      try {
        window.localStorage.setItem(sortStorageKey, JSON.stringify({
          key: this.sortKey,
          dir: this.sortDir,
        }));
      } catch (e) {
        // Private mode: sorting works for this visit, it just is not remembered.
      }
    },
    // Directories stay ahead of files, like the old mtime-weighted sort; the
    // chosen key and direction only order the entries inside each group.
    sortFiles: function (files) {
      var that = this;
      var dirs = [];
      var others = [];
      files.forEach(function (f) {
        (f.type == 'dir' ? dirs : others).push(f);
      });
      var compare = function (a, b) {
        return that.compareFiles(a, b);
      };
      dirs.sort(compare);
      others.sort(compare);
      return dirs.concat(others);
    },
    compareFiles: function (a, b) {
      var result = 0;
      if (this.sortKey == 'name') {
        result = compareNames(a.name, b.name);
      } else {
        if (this.sortKey == 'type') {
          result = compareNames(getExtention(a.name).toLowerCase(), getExtention(b.name).toLowerCase());
        } else {
          // size and mtime arrive as plain numbers in the listing JSON.
          result = (Number(a[this.sortKey]) || 0) - (Number(b[this.sortKey]) || 0);
        }
        if (result === 0) {
          // Equal values fall back to the name so the order stays stable.
          result = compareNames(a.name, b.name);
        }
      }
      return this.sortDir == 'asc' ? result : -result;
    },
    clampPage: function () {
      var lastPage = this.totalPages;
      if (this.page > lastPage) {
        this.page = lastPage;
      } else if (this.page < 1) {
        this.page = 1;
      }
    },
    goToPage: function (page) {
      this.page = Math.min(Math.max(1, page), this.totalPages);
    },
    removeAllUploads: function () {
      this.myDropzone.removeAllFiles();
    },
    parentDirectory: function (path) {
      return path.replace('\\', '/').split('/').slice(0, -1).join('/')
    },
    changeParentDirectory: function (path) {
      var parentDir = this.parentDirectory(path);
      loadFileOrDir(parentDir);
    },
    genInstallURL: function (name, noEncode) {
      var parts = [location.host];
      var pathname = decodeURI(location.pathname);
      if (!name) {
        parts.push(pathname);
      } else if (getExtention(name) == "ipa") {
        parts.push("/-/ipa/link", pathname, encodeURIComponent(name));
      } else {
        parts.push(pathname, name);
      }
      var urlPath = location.protocol + "//" + pathJoin(parts);
      return noEncode ? urlPath : encodeURI(urlPath);
    },
    genQrcode: function (name, title) {
      var urlPath = this.genInstallURL(name, true);
      $("#qrcode-title").html(title || name || location.pathname);
      $("#qrcode-link").attr("href", urlPath);
      $('#qrcodeCanvas').empty().qrcode({
        text: encodeURI(urlPath),
      });

      $("#qrcodeRight a").attr("href", urlPath);
      $("#qrcode-modal").modal("show");
    },
    genDownloadURL: function (f) {
      var search = location.search;
      var sep = search == "" ? "?" : "&"
      return location.origin + this.getEncodePath(f.name) + location.search + sep + "download=true";
    },
    shouldHaveQrcode: function (name) {
      return ['apk', 'ipa'].indexOf(getExtention(name)) !== -1;
    },
    isImage: function (f) {
      return !!f && f.type == "file" && hasExtension(f.name, imageExtensions);
    },
    isVideo: function (f) {
      return !!f && f.type == "file" && hasExtension(f.name, videoExtensions);
    },
    isEditable: function (name) {
      return hasExtension(name, editableExtensions);
    },
    editFile: function (f, e) {
      e.preventDefault();
      // Carry the current query string so ?token=... keeps working on the
      // editor page, where the save request needs it.
      var search = location.search;
      var sep = search == "" ? "?" : "&";
      window.location.href = this.getEncodePath(f.name) + search + sep + "op=edit";
    },
    genThumbURL: function (f) {
      var url = this.getEncodePath(f.name);
      // Media fragments make the browser decode the frame at 0.1s, which gives
      // video rows a poster without a server-side thumbnailer or ffmpeg.
      return this.isVideo(f) ? url + '#t=0.1' : url;
    },
    genFileClass: function (f) {
      if (f.type == "dir") {
        if (f.name == '.git') {
          return 'fa-git-square';
        }
        return "fa-folder-open";
      }
      if (this.isImage(f)) {
        return "fa-file-picture-o";
      }
      var ext = getExtention(f.name).toLowerCase();
      switch (ext) {
        case "go":
        case "py":
        case "js":
        case "java":
        case "c":
        case "cpp":
        case "h":
          return "fa-file-code-o";
        case "pdf":
          return "fa-file-pdf-o";
        case "zip":
          return "fa-file-zip-o";
        case "mp3":
        case "wav":
          return "fa-file-audio-o";
        case "ipa":
        case "dmg":
          return "fa-apple";
        case "apk":
          return "fa-android";
        case "exe":
          return "fa-windows";
      }
      return "fa-file-text-o"
    },
    clickFileOrDir: function (f, e) {
      var reqPath = this.getEncodePath(f.name)
      // TODO: fix here tomorrow
      if (f.type == "file") {
        if (this.isVideo(f)) {
          window.location.href = '/-/video-player' + reqPath;
        } else {
          window.location.href = reqPath;
        }
        e.preventDefault()
        return;
      }
      loadFileOrDir(reqPath);
      e.preventDefault()
    },
    changePath: function (reqPath, e) {
      loadFileOrDir(reqPath);
      e.preventDefault()
    },
    showInfo: function (f) {
      console.log(f);
      $.ajax({
        url: this.getEncodePath(f.name),
        data: {
          op: "info",
        },
        method: "GET",
        success: function (res) {
          $("#file-info-title").text(f.name);
          $("#file-info-content").text(JSON.stringify(res, null, 4));
          $("#file-info-modal").modal("show");
          // console.log(JSON.stringify(res, null, 4));
        },
        error: function (jqXHR, textStatus, errorThrown) {
          showErrorMessage(jqXHR)
        }
      })
    },
    makeDirectory: function () {
      var name = window.prompt("current path: " + location.pathname + "\nplease enter the new directory name", "")
      console.log(name)
      if (!name) {
        return
      }
      if(!checkPathNameLegal(name)) {
        alert("Name should not contains any of \\/:*<>|")
        return
      }
      $.ajax({
        url: this.getEncodePath(name),
        method: "POST",
        success: function (res) {
          console.log(res)
          loadFileList()
        },
        error: function (jqXHR, textStatus, errorThrown) {
          showErrorMessage(jqXHR)
        }
      })
    },
    deletePathConfirm: function (f, e) {
      e.preventDefault();
      if (!e.altKey) { // skip confirm when alt pressed
        if (!window.confirm("Delete " + f.name + " ?")) {
          return;
        }
      }
      $.ajax({
        url: this.getEncodePath(f.name),
        method: 'DELETE',
        success: function (res) {
          loadFileList()
        },
        error: function (jqXHR, textStatus, errorThrown) {
          showErrorMessage(jqXHR)
        }
      });
    },
    updateBreadcrumb: function (pathname) {
      var pathname = decodeURI(pathname || location.pathname || "/");
      pathname = pathname.split('?')[0]
      var parts = pathname.split('/');
      this.breadcrumb = [];
      if (pathname == "/") {
        return this.breadcrumb;
      }
      var i = 2;
      for (; i <= parts.length; i += 1) {
        var name = parts[i - 1];
        if (!name) {
          continue;
        }
        var path = parts.slice(0, i).join('/');
        this.breadcrumb.push({
          name: name + (i == parts.length ? ' /' : ''),
          path: path
        })
      }
      return this.breadcrumb;
    },
    loadPreviewFile: function (filepath, e) {
      if (e) {
        e.preventDefault() // may be need a switch
      }
      var that = this;
      $.getJSON(pathJoin(['/-/info', location.pathname]))
          .then(function (res) {
            console.log(res);
            that.preview.filename = res.name;
            that.preview.filesize = res.size;
            return $.ajax({
              url: '/' + res.path,
              dataType: 'text',
            });
          })
          .then(function (res) {
            console.log(res)
            that.preview.contentHTML = '<pre>' + res + '</pre>';
            console.log("Finally")
          })
          .done(function (res) {
            console.log("done", res)
          });
    },
    loadAll: function () {
      // TODO: move loadFileList here
    },
  }
})

window.onpopstate = function (event) {
  if (location.search.match(/\?search=/)) {
    location.reload();
    return;
  }
  loadFileList(null, true)
}

function loadFileOrDir(reqPath) {
  let requestUri = reqPath + location.search
  var retObj = loadFileList(requestUri, true)
  if (retObj !== null) {
    retObj.done(function () {
      window.history.pushState({}, "", requestUri);
    });
  }

}

function loadFileList(pathname, resetPage) {
  var pathname = pathname || location.pathname + location.search;
  var retObj = null
  if (getQueryString("raw") !== "false") { // not a file preview
    var sep = pathname.indexOf("?") === -1 ? "?" : "&"
    retObj = $.ajax({
      url: pathname + sep + "json=true",
      dataType: "json",
      cache: false,
      success: function (res) {
        // No sorting here: computedFiles orders the list (directories first,
        // then by sortKey/sortDir) so the order reacts to the sort controls.
        vm.files = res.files;
        if (resetPage) {
          vm.page = 1;
        }
        vm.auth = res.auth;
        vm.updateBreadcrumb(pathname);
      },
      error: function (jqXHR, textStatus, errorThrown) {
        showErrorMessage(jqXHR)
      },
    });

  }

  vm.previewMode = getQueryString("raw") == "false";
  if (vm.previewMode) {
    vm.loadPreviewFile();
  }
  return retObj
}

Vue.filter('fromNow', function (value) {
  return moment(value).fromNow();
})

Vue.filter('formatBytes', function (value) {
  var bytes = parseFloat(value);
  if (bytes < 0) return "-";
  else if (bytes < 1024) return bytes + " B";
  else if (bytes < 1048576) return (bytes / 1024).toFixed(0) + " KB";
  else if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + " MB";
  else return (bytes / 1073741824).toFixed(1) + " GB";
})

$(function () {
  $.scrollUp({
    scrollText: '', // text are defined in css
  });

  // For page first loading
  loadFileList(location.pathname + location.search, true)

  // update version
  $.getJSON("/-/sysinfo", function (res) {
    vm.version = res.version;
  })

  var clipboard = new Clipboard('.btn');
  clipboard.on('success', function (e) {
    console.info('Action:', e.action);
    console.info('Text:', e.text);
    console.info('Trigger:', e.trigger);
    $(e.trigger)
        .tooltip('show')
        .mouseleave(function () {
          $(this).tooltip('hide');
        })

    e.clearSelection();
  });
});
