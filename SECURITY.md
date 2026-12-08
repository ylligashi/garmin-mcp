# Security policy

## Supported versions

Until v1.0, security fixes go only into the latest release.

## Reporting a vulnerability

Please report vulnerabilities **privately**. Use the repository's **Security → Report a vulnerability** button, which opens a GitHub private security advisory. Do not open a public issue.

Do not include real credentials, tokens or health data in a report. Synthetic reproductions are preferred.

You can expect an acknowledgement within 7 days. Fixes will be coordinated with you before disclosure.

## Scope and design notes

- The server is read-only. It never writes to Garmin.
- Remote mode requires OAuth bearer tokens. Each token's issuer, audience, expiry, signature and subject are validated, and tokens are never passed through to Garmin.
- Garmin credentials are only read from the environment, such as Fly secrets or a protected `.env` file. They are never logged or returned to clients.
- Every operator runs their own instance. The project runs no shared service.
