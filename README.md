# QR Guard

A Chrome, Edge and Brave extension that covers QR codes on web pages, shows the
address inside, follows its redirects, and lets the user decide to continue.
It works as soon as it is installed. There is no server, account or setting.

## Download and install

You need Chrome, Edge or Brave, version 142 or later.

1. At the top of this repository's main page, click the green **Code** button,
   then **Download ZIP**.
2. Unzip `qr-guard-main.zip`. Keep the folder somewhere permanent, because the
   browser runs QR Guard from it.
3. Open `chrome://extensions` and turn on **Developer mode**. In Edge the page is
   `edge://extensions`, and in Brave it is `brave://extensions`.
4. Click **Load unpacked** and choose the `extension` folder inside the unzipped
   folder. Choosing the outer folder gives a "Manifest file is missing" error.
5. Reload any tabs that were already open. QR Guard starts working in them then.

To check that it works, open a page with a QR code, such as
[python-qrcode](https://github.com/lincolnloop/python-qrcode). A dark red cover
should appear over each code. Click one to see where it leads.

### Update to a newer version

QR Guard does not update itself when installed this way. Remove it on the
extensions page, then follow the steps above again.

## How it works

1. It takes a screenshot of the visible page when something changes, and every
   two seconds. It reads any QR codes in it on the device.
2. It draws a cover over each code. The page's own content is not hidden,
   changed or downloaded again, unless a page keeps deleting the covers. Then
   the element holding the code is hidden instead.
3. Clicking a cover opens a small panel under the browser's toolbar. It shows
   the code's address, asks each site in the chain where it redirects to, and
   lists the answers. Clicking anywhere else closes it. A fullscreen browser
   leaves fullscreen first, because the panel needs the toolbar.
4. **Continue** opens the final address that was displayed.
5. **Show the code until I refresh** uncovers it on that page. Refreshing the page
   covers it again.

## How it stays safe

- Codes are read by a WebAssembly reader, which the browser sandboxes. The text
  found is only ever displayed as text.
- Nothing contacts a code's address until the user clicks its cover.
- Checking redirects does not open the page. No script, image or style in it is
  loaded, nothing is saved, and no cookies or referrer are sent.
- The check refuses addresses on the user's own network.
- The address and the Continue button are in a panel that belongs to the
  browser. Web pages cannot read, cover or click it.
- Screenshots stay in memory on the device.

## Limits

- A code is visible for about half a second before its cover appears.
- Checking redirects contacts the site from the user's computer. The site sees
  their internet address, as it would on any visit, and can tell that the code
  was opened.
- Redirects made by scripts inside a page are not followed, and a site can show
  the check something different from what it shows a visitor.
- Badly damaged, very small or heavily stylised codes may not be recognised.
- Browser pages such as `chrome://` and the Chrome Web Store are off limits to
  extensions, and nothing outside the browser is covered.

## Tests

```bash
npm install && npm test
```

GitHub runs the same tests on every pull request.

## Licence

QR Guard is under the [MIT licence](LICENSE). It includes the QR code reader from
[zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT) and
[zxing-cpp](https://github.com/zxing-cpp/zxing-cpp) (Apache 2.0). Their licences
are in `extension/vendor/zxing/`.
