# Tractor spare parts catalogue

A web catalogue with 3D exploded views. Upload a STEP or GLB file of an assembly and it becomes a page with a numbered parts list, an exploded view and a take-apart animation.

## Run it

Needs Node.js 20.19 or newer.

```sh
npm install
npm run build
npm start          # http://localhost:3000
```

For development use `npm run dev`. Run the tests with `npm test`.

## Settings

| Variable | Use |
| --- | --- |
| `ADMIN_PASSWORD` | Password for staff. **Set this before putting the site online.** Without it anyone can edit, so the server only accepts connections from the same computer. |
| `PORT` | Default `3000`. |
| `HOST` | Address to listen on when a password is set. Default `0.0.0.0`. |
| `DATA_DIR` | Where uploads are stored. Default `data/`. Back this folder up. |

Customers can look at everything without signing in. Staff sign in to add, edit and delete. Put the site behind HTTPS so the password is not sent in the clear.

## Preparing files

- Export the whole assembly as **one** STEP file (AP214 or AP242 keeps colours) or one `.glb`. Parts must stay separate; a merged solid cannot be exploded.
- Name parts `PARTNUMBER Name` in CAD, for example `87340123 Bearing`, and the part number is filled in for you. Numbers need at least four digits in a row.
- Identical parts are counted as one line with a quantity.
- STEP files are converted in the browser of the person uploading. Only the GLB is stored, not the original STEP file. The upload limit is 500 MB.

## How it is built

- `server/index.mjs`: Express server; stores each assembly as a folder with `meta.json`, `model.glb` and `cover.png`.
- `src/convert.worker.ts`: STEP to GLB, using OpenCascade (`occt-import-js`).
- `src/parts.ts`: finds the parts list in a model. `src/explode.ts`: works out the exploded positions.
- `src/viewer.ts`: the three.js view. The `.tsx` files are the React pages.
- `scripts/make-sample.mjs`: makes the sample wheel hub. Its part numbers are invented.
