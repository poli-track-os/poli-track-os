# SecureDrop operational boundary

SecureDrop is not a Poli-Track connector. A production tip line must be a
separate project with separate hardware, onion services, accounts,
administrators, logs, backups, and incident response.

Poli-Track must never query the SecureDrop Journalist API or mirror source
identities, codenames, messages, counts, credentials, or submissions. The
newsroom tip page is readiness guidance only.

The permitted handoff is deliberately manual:

1. A trained journalist uses the dedicated Secure Viewing Station.
2. They create a purpose-limited export that is safe for the investigation.
3. They remove source codenames, transport metadata, document metadata, and
   irrelevant personal data.
4. A second journalist reviews the sanitization.
5. The sanitized artifact enters an end-to-end encrypted investigation through
   the local companion and receives new provenance describing the handoff.

The original submission remains inside SecureDrop's operational boundary. No
SecureDrop material, including ciphertext, is eligible for public-node
replication without a later, explicit legal and editorial publication process.

Do not advertise tip intake until a qualified independent review confirms the
SecureDrop deployment, Tails workstations, MFA, air-gapped viewing station,
key custody, backups, training, and emergency procedures are ready. Follow the
[official SecureDrop documentation](https://docs.securedrop.org/en/stable/)
rather than adapting the ordinary newsroom stack.
