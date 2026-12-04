# PostgreSQL 16 Standardization & Upgrade Runbook

All CodeSkill infrastructure definitions (`terraform/modules/rds`, `docker-compose.yml`, `docker-compose.local.yml`, `deployment/judges/*`, and `terraform/userdata/judge0.sh.tftpl`) are standardized on **PostgreSQL 16**.

> [!CAUTION]
> **Major-Version Data Directory Rule:** PostgreSQL 16 cannot directly mount an existing PostgreSQL 13, 14, or 15 data directory (`/var/lib/postgresql/data`). Always back up or dump data before switching major container versions, and never run an RDS major-version upgrade without a verified snapshot.

---

## 1. AWS RDS Major-Version Upgrade Procedure (PG 14 → PG 16)

`terraform/modules/rds` defaults to `engine_version = "16"` with `allow_major_version_upgrade = false` as a safety gate so existing databases are never upgraded unexpectedly.

### Pre-Upgrade Checklist
1. **Enable Automated Backups:** Ensure `backup_retention_period >= 7` (note: `terraform/environments/production/main.tf` previously used `0` and should be raised before production upgrades).
2. **Verify Available Engine Versions:**
   ```bash
   aws rds describe-db-engine-versions \
     --engine postgres \
     --engine-version 16 \
     --region ap-south-1 \
     --query 'DBEngineVersions[].EngineVersion'
   ```
3. **Take a Manual Pre-Upgrade Snapshot:**
   ```bash
   aws rds create-db-snapshot \
     --db-instance-identifier <db-identifier> \
     --db-snapshot-identifier pre-pg16-upgrade-$(date +%Y%m%d%H%M)
   ```
4. **Verify Parameter Group Compatibility:** `aws_db_parameter_group.postgres` derives `family = "postgres16"` automatically when `create_parameter_group = true`.

### Execution & Post-Upgrade Steps
1. Schedule a maintenance window (expect 5–15 minutes of DB downtime).
2. Temporarily set `allow_major_version_upgrade = true` in your Terraform variables/tfvars and run `terraform plan` + `terraform apply`.
3. Immediately after upgrade completion, refresh optimizer statistics across the primary DB and any RDS-hosted submission shards:
   ```sql
   ANALYZE;
   ```
4. Reset `allow_major_version_upgrade = false` after the upgrade succeeds.
5. **Rollback Plan:** In-place downgrade from PG 16 to PG 14 is not supported by AWS RDS. Roll back by restoring the pre-upgrade manual snapshot (`aws rds restore-db-instance-from-db-snapshot`).

---

## 2. Docker Compose Local & Judge0 Volume Migration (PG 13 / 15 → PG 16)

If you have existing local Docker volumes (`postgres-data`, `codeskill-local-postgres-data`, `submission-shard-*-data`, or `judge0-postgres-data`) initialized on PostgreSQL 13 or 15:

### Option A: Preserve Existing Local Data (`pg_dumpall`)
1. While the old PostgreSQL container is still running, export all databases and roles:
   ```bash
   docker compose exec postgres pg_dumpall -U postgres > pre_pg16_dump.sql
   ```
2. Stop containers and remove the old PG 13/15 volume:
   ```bash
   docker compose down
   docker volume rm <volume-name>
   ```
3. Start PostgreSQL 16 and restore:
   ```bash
   docker compose up -d postgres
   # Wait for pg_isready
   docker compose exec -T postgres psql -U postgres < pre_pg16_dump.sql
   ```

### Option B: Fresh Local / Ephemeral Judge0 Database
For disposable local dev or ephemeral Judge0 queue DBs:
```bash
docker compose down -v
docker compose up -d
```
