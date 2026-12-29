# Tractor spare parts catalogue

A web catalogue with 3D exploded views, organised as **Tractor → Aggregate → Assembly → Parts**.

Customers choose a tractor, an aggregate (engine, front axle…) and an assembly, then see it in 3D with a numbered parts list. Staff manage everything under **Admin**.

## Put it live on Render

`render.yaml` describes the whole setup.

1. In Render choose **New → Blueprint**, connect this repository and pick the branch.
2. Apply. Render creates a strong `ADMIN_PASSWORD`; read or change it on the service's **Environment** page.
3. Open the address Render gives you, go to **Admin** and add your first tractor.

Uploads are kept on a 5 GB Render disk, which needs a paid plan. On Render's free plan every upload is deleted when the service restarts. The disk can be made larger later but not smaller.

## Filling the catalogue

1. **Admin → Add tractor.** The usual aggregates are created for you; rename, reorder, add or remove them. Empty ones are not shown to customers.
2. **Upload GLB files** next to an aggregate. Choose several at once to go through them one by one. Files are made smaller for the web automatically.
3. Open an assembly and choose **Edit parts** to fill in names, part numbers and notes, or download the list as CSV, fill it in with Excel and load it back.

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

Customers can look at everything without signing in. Put the site behind HTTPS (Render does this for you) so the password is not sent in the clear.

## Preparing files

- One `.glb` for each assembly (STEP files also work). Parts must stay separate; a merged solid cannot be exploded.
- Name parts `PARTNUMBER Name` in CAD, for example `87340123 Bearing`, and the part number is filled in for you. Numbers need at least four digits in a row.
- Some online converters break parts into thousands of loose surfaces and drop all names. Those files are detected and joined back into parts (`src/stitch.ts`, `src/rebuild.ts`), but names must then be typed in. Uploading the original STEP file avoids this.
- In **Edit parts**, tick lines to join them into one part or remove them. Hold Shift to tick a range.
- Identical parts are counted as one line with a quantity.
- Files are converted and compressed in the browser of the person uploading, and only that lighter GLB is stored. Keep your originals. The limit after compression is 500 MB.
- `public/sample/front-hub.glb` is a sample to practise with.

## How it is built

- `server/index.mjs`: Express server; keeps tractors in `catalogue.json` and each assembly in its own folder.
- `src/prepare.worker.ts`: STEP to GLB (`occt-import-js`), then compression (glTF Transform, meshopt).
- `src/parts.ts`: finds the parts list in a model. `src/explode.ts`: works out the exploded positions.
- `src/viewer.ts`: the three.js view. The `.tsx` files are the React pages.
- `scripts/make-sample.mjs`: makes the sample wheel hub. Its part numbers are invented.
