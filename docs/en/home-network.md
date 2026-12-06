# Home network setup

[العربية](../ar/home-network.md) · [Documentation index](../README.md)

The app runs on one Windows computer (the **server**) and is used by phones and laptops on the same home network. This page covers what has to be right on the network side: the server's address, the firewall, and keeping the app off the internet.

All addresses below are examples. Yours will be different.

- [1. How devices find the server](#1-how-devices-find-the-server)
- [2. Find the server's local IP address](#2-find-the-servers-local-ip-address)
- [3. Keep the IP from changing (DHCP reservation)](#3-keep-the-ip-from-changing-dhcp-reservation)
- [4. The Windows firewall](#4-the-windows-firewall)
- [5. localhost vs the LAN address](#5-localhost-vs-the-lan-address)
- [6. Keeping it inside your network](#6-keeping-it-inside-your-network)
- [7. Checklist when a device can't connect](#7-checklist-when-a-device-cant-connect)

## 1. How devices find the server

Your router gives every device a **local IP address**, usually something like `192.168.1.x`, `192.168.0.x` or `10.0.0.x`. Phones reach the app at the server's address:

```
https://192.168.1.50
```

Only devices connected to the same router can use that address. It means nothing on the internet or on mobile data.

## 2. Find the server's local IP address

The easiest way: `start.bat` and `status.bat` print it. You can also check by hand:

```bat
ipconfig
```

Look for the adapter you actually use (*Wireless LAN adapter Wi-Fi* or *Ethernet adapter Ethernet*) and its **IPv4 Address**. Ignore adapters named VMware, VirtualBox, Hyper-V (`vEthernet`), WSL or Docker; phones can't reach those. `start.bat` lists real adapters first and marks virtual ones.

**The address can change.** Routers hand out addresses for a limited time (a DHCP lease). After a router restart, a long time switched off, or a move from Wi-Fi to cable, the server may get a different one. When that happens:

- phones get *This site can't be reached* at the old address;
- the HTTPS certificate no longer matches the new address.

Running `start.bat` again fixes the certificate side by itself: it notices the new IP, issues a new certificate from the same authority and restarts Caddy. Phones don't need anything reinstalled; they just need the new address. To avoid this altogether, reserve the address in the router.

## 3. Keep the IP from changing (DHCP reservation)

A DHCP reservation tells the router: "always give this computer the same address". It's done in the router, not in Windows, and every brand names it a little differently.

1. Find the server's **MAC address** (also called *physical address*):

   ```bat
   ipconfig /all
   ```

   Under the adapter you use, note **Physical Address**, for example `A1-B2-C3-D4-E5-F6`.

   On Wi-Fi, Windows may use a *random hardware address* for some networks. Turn it off for your home network so the MAC stays the same: *Settings → Network & internet → Wi-Fi → your network → Random hardware addresses → Off*. Then check `ipconfig /all` again.

2. Sign in to the router's admin page. The address is usually printed on a sticker on the router (often `192.168.1.1` or `192.168.0.1`).
3. Look for a section called something like **DHCP reservation**, **Address reservation**, **Static lease**, **Fixed IP** or **Bind IP to MAC**, usually under LAN, DHCP or Network.
4. Add a reservation: pick the server from the list of connected devices, or type its MAC, and choose an address. Keeping the one it already has is simplest.
5. Save. Restart the server's network connection (or the computer) and check `ipconfig` again.

Avoid setting a static IP inside Windows itself unless you know your network well: if it collides with an address the router hands out, both devices break.

## 4. The Windows firewall

Windows blocks incoming connections by default, so phones can't reach the server until you allow them. The project includes one script for this, which adds exactly one narrow rule.

**First, set the network profile to Private.** Windows treats "Public" networks (cafés, airports) as hostile and "Private" ones (home) as trusted. Use: *Settings → Network & internet → Wi-Fi (or Ethernet) → your network → Network profile type → Private*. `start.bat` warns you if the active network is Public. Never mark a café, hotel or other shared Wi-Fi as Private.

**Then run `firewall-allow.bat`** and accept the administrator prompt. It runs this command:

```bat
netsh advfirewall firewall add rule name="Daily Workout Tracker (LAN)" dir=in action=allow ^
      protocol=TCP localport=443 profile=private remoteip=localsubnet edge=no
```

What each part means:

| Part | Effect |
|---|---|
| `dir=in action=allow protocol=TCP localport=443` | Lets in HTTPS connections to port 443 only (`HTTPS_PORT`). Nothing else is opened. |
| `profile=private` | Applies only when Windows is on a Private network. On public Wi-Fi the port stays closed. |
| `remoteip=localsubnet` | Only devices on the same subnet as the server get through. |
| `edge=no` | No traversal from outside the network. |

Running it again replaces the rule instead of adding a duplicate. `firewall-remove.bat` deletes it.

Ports 3000 (the app itself) and the database are **not** opened: in HTTPS mode the app listens on `127.0.0.1` only, and the database is a file with no network port at all.

**If Windows shows a pop-up** like *"Windows Defender Firewall has blocked some features of caddy.exe"*, tick **Private networks** only and leave **Public** unticked. If someone clicked *Cancel* or *Block* there, Windows creates a **Block** rule for `caddy.exe` that can override the allow rule. `start.bat` detects that and tells you where to remove it: *Windows Defender Firewall with Advanced Security → Inbound Rules*.

If you use a third-party firewall or antivirus suite, it may have its own rules. Allow TCP 443 from the local network there in the same narrow way.

## 5. localhost vs the LAN address

| Address | Works from | Notes |
|---|---|---|
| `https://localhost` | the server only | `localhost` always means "this device". On a phone it means the phone, so it won't find the server. |
| `https://192.168.1.50` | every device on the network, including the server | The address to use on phones and other PCs. |
| `http://127.0.0.1:3000` | the server only | The app directly, without Caddy. Useful for troubleshooting only. |

Pick **one** address per device and stick to it. Sign-ins, installed apps and offline data are kept separately for each address, so if you sign in at `https://localhost` and later open `https://192.168.1.50`, the browser treats them as two different sites. On phones, always use the LAN address.

## 6. Keeping it inside your network

The app is meant for your home network only, and it's protected in three layers:

1. **Router:** don't create port forwarding, DMZ or UPnP mappings for this app. Without them, the router never passes internet traffic to the server.
2. **Windows firewall:** the rule above only admits the local subnet on Private networks.
3. **App and Caddy:** with `LAN_ONLY=true` (the default), the app drops connections from public IP addresses before reading anything, and Caddy refuses them too. Carrier-grade NAT addresses (`100.64.0.0/10`) are refused as well, since other customers of your provider share them.

Don't expose the app with tunnels (Cloudflare Tunnel, ngrok and the like), a VPS or port forwarding. It wasn't designed or reviewed for the open internet. If you need access from outside, a VPN into your own home network (for example a VPN feature on your router) keeps the app private, but setting that up is outside the scope of this guide.

## 7. Checklist when a device can't connect

1. Is the phone on the **same Wi-Fi** as the server, and not on mobile data or a guest network?
2. Does `https://localhost` work on the server itself? If not, the problem is the server: run `status.bat` and look at `logs\`.
3. Is the address right? Compare it with what `status.bat` prints now (the IP may have changed).
4. Is the network profile **Private**, and has `firewall-allow.bat` been run?
5. Does the router have **AP isolation** / **client isolation** turned on? It blocks devices from talking to each other. Turn it off for your main network.
6. A certificate warning instead of a timeout means the network is fine and the phone doesn't trust the certificate yet: see [HTTPS and certificates](https.md#9-troubleshooting-https).

More symptoms are covered in [Troubleshooting](troubleshooting.md).
