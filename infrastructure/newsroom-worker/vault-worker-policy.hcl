path "transit/decrypt/newsroom-evidence" {
  capabilities = ["update"]
}

path "secret/data/poli-track/google-drive/+/tokens" {
  capabilities = ["create", "read", "update"]
}

path "secret/delete/poli-track/google-drive/+/tokens" {
  capabilities = ["update"]
}
