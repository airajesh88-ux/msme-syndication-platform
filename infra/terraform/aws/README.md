# Target cloud: AWS, India (written and reviewed, not applied)

The PoC runs on Vercel and Neon. This is the production layout for the move described in SPEC
section 12, for AWS Mumbai (`ap-south-1`) with backups in Hyderabad (`ap-south-2`). Azure (Central
India) and Google Cloud (asia-south1) have the same shape; the choice is open question 3.

| File | What it creates |
|---|---|
| `network.tf` | VPC across 3 zones: public subnets for the load balancer only, app subnets with outbound NAT, data subnets with no internet route; S3 endpoint; rejected-traffic flow logs |
| `kms_secrets.tf` | Customer-managed keys (data, field encryption, DR copies) with yearly rotation; Secrets Manager entries whose values are set by hand, never in state |
| `database.tf` | PostgreSQL 16 Multi-AZ, encrypted, not public, TLS forced, pgaudit, 35-day point-in-time backups copied to Hyderabad, a read replica, deletion protection |
| `storage.tf` | Documents bucket with Object Lock (compliance mode, retention from the record-keeping policy), KMS encryption, public access blocked, TLS only |
| `ecs.tf` | Fargate cluster; `web` service (2 to 8 tasks, autoscaling on CPU, rollback on failed deploys, read-only filesystem); a daily jobs task run by EventBridge Scheduler calling the same protected cron endpoint as Vercel Cron; least-privilege roles |
| `edge.tf` | Application load balancer (TLS 1.2+, access logs) behind AWS WAF: managed rules, a rate limit on sign-in, optional office-only `/admin` |
| `logging.tf` | Encrypted app logs (400 days), CloudTrail with log validation into a write-once bucket, GuardDuty, Security Hub, alarms to an SNS topic |

CI runs `terraform fmt -check` and `terraform validate` on every push; nothing is applied from CI.

## Before the first `terraform apply`
1. An AWS account (ideally an organisation with separate prod and staging accounts), and an S3 state bucket with a DynamoDB lock table; uncomment the backend block in `versions.tf`.
2. A domain and an ACM certificate in `ap-south-1`.
3. Two adapters in `packages/adapters`, behind the existing interfaces: S3 storage (Object Lock retention on write) and AWS KMS for field keys. The app reads `STORAGE_DRIVER` and `KMS_DRIVER` to pick them.
4. An image pushed to ECR from `infra/Dockerfile`.
5. Then follow SPEC section 12 steps 1 to 6 (apply, deploy, switch adapters, migrate data with hashes checked and the audit chain re-verified, a read-only parallel run, DNS cut-over, a post-move penetration test).
