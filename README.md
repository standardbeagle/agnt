# site-media

The videos of agnt's docs site, at the paths they have under `site/static/` on
`main`. They are kept off `main` because `go install` downloads the whole
repository and refuses more than 500 MB.

Add a video from a checkout of `main`, never by hand:

    cd site && npm run media -- publish video/<name>.webm

Never rewrite or delete this branch: `site/media.commit` on `main` and in every
release names a commit of it.
