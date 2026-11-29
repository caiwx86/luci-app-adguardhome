'use strict';
'require fs';
'require uci';
'require ui';
'require baseclass';

var AGH_INIT = '/etc/init.d/AdGuardHome';

function addStyles() {
	var id = 'adg-shared-css';
	if (document.getElementById(id))
		return;
	var href = L.resource('adguardhome/adg.css');
	if (href.indexOf('?') < 0)
		href += '?v=24';
	var link = E('link', {
		'id': id,
		'rel': 'stylesheet',
		'href': href
	});
	document.head.appendChild(link);
}

function notify(text, type) {
	if (window.ui && ui.addNotification) {
		var p = E('p', {}, text);
		ui.addNotification(null, p, type || 'info');
	}
}

function run(command, args) {
	return fs.exec(command, args || []).catch(function(err) {
		return { code: -1, stdout: '', stderr: String(err) };
	});
}

function runInit(action) {
	return run(AGH_INIT, [action]);
}

function serviceStatus() {
	return runInit('status').then(function(r) {
		return r.code === 0;
	});
}

function readDnsPort(path) {
	return fs.read(path).then(function(text) {
		var inDns = false, port = '53';
		var lines = text.split('\n');
		for (var i = 0; i < lines.length; i++) {
			var line = lines[i];
			if (/^dns:\s*$/.test(line) || /^dns:\s*#/.test(line)) {
				inDns = true;
			}
			else if (/^\S/.test(line)) {
				inDns = false;
			}
			else if (inDns) {
				var m = line.match(/^\s+port:\s*(\d+)/);
				if (m) {
					port = (m[1] === '0') ? '53' : m[1];
					break;
				}
			}
		}
		return port;
	}).catch(function() { return '53'; });
}

function firewallBackend() {
	return Promise.all([
		fs.stat('/sbin/fw4').then(function() { return true; }).catch(function() { return false; }),
		fs.stat('/usr/sbin/fw4').then(function() { return true; }).catch(function() { return false; }),
		fs.stat('/sbin/iptables').then(function() { return true; }).catch(function() { return false; }),
		fs.stat('/usr/sbin/iptables').then(function() { return true; }).catch(function() { return false; })
	]).then(function(r) {
		if (r[0] || r[1]) return 'nftables (fw4)';
		if (r[2] || r[3]) return 'iptables (fw3)';
		return 'unknown';
	});
}

function wanDevice() {
	return uci.get('network', 'wan', 'device') || uci.get('network', 'wan', 'ifname') || 'wan';
}

function addWrap(node) {
	node.classList.add('adg-wrap');
	return node;
}

return baseclass.extend({
	AGH_INIT: AGH_INIT,
	addStyles: addStyles,
	notify: notify,
	run: run,
	runInit: runInit,
	serviceStatus: serviceStatus,
	readDnsPort: readDnsPort,
	firewallBackend: firewallBackend,
	wanDevice: wanDevice,
	addWrap: addWrap
});
