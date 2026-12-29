# Firestore setup

The backend writes new analyses to `briefs/{briefId}`. The document contains
the source text and analysis, the brief version, the redaction flag, timestamps,
and a SHA-256 hash of the anonymous access token. The raw access token is
returned to the client but is never stored in Firestore.

Client replies will be stored in the nested collection
`briefs/{briefId}/replies/{replyId}` by the reply-reconciliation endpoint.
Firestore creates that collection when the first reply is written.

## Configure local development

1. Create a Firebase project and enable Firestore.
2. Copy `backend/.env.example` to `backend/.env` and set
   `FIRESTORE_PROJECT_ID` to the project ID.
3. Authenticate the backend with Application Default Credentials. For local
   development, either run `gcloud auth application-default login`, or set
   `GOOGLE_APPLICATION_CREDENTIALS` to a service-account JSON file stored
   outside this repository. Never commit or share that JSON file.
4. Give the local identity the minimum Firestore data access it needs
   (Firestore/Datastore User), rather than using an owner account.
5. From the repository root, deploy the deny-by-default client rules with
   `firebase deploy --only firestore:rules`.

In production, use the hosting platform's attached service identity instead of
shipping a service-account JSON key. To use the Firestore emulator locally, set
`FIRESTORE_EMULATOR_HOST` and `FIRESTORE_PROJECT_ID` in the local environment.

## Access control

The rules deny all direct client reads and writes, including nested reply
documents. The backend uses the Admin SDK, which bypasses Firestore rules, so
all future anonymous brief reads and updates must be authorized by validating
the supplied bearer token against `accessTokenHash` on the server.
