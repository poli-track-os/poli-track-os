# Bootstrap trust

Place the independently distributed, threshold-signed TUF `root.json` in this
directory. The installer deliberately does not download or generate this file:
doing so from the same mirror would defeat bootstrap trust.
