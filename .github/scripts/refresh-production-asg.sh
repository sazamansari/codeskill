#!/usr/bin/env bash
set -euo pipefail

group=${1:?Auto Scaling group name is required}
region=${AWS_REGION:?AWS region is required}

desired_capacity=$(aws autoscaling describe-auto-scaling-groups --region "$region" \
  --auto-scaling-group-names "$group" --query 'AutoScalingGroups[0].DesiredCapacity' --output text)
if [[ ! $desired_capacity =~ ^[1-9][0-9]*$ ]]; then
  echo "::error::Auto Scaling group $group is missing or has no desired capacity." >&2
  exit 1
fi

# The launch template pulls the ECR latest tag, so replace instances that
# already use the current template as well. Allow new capacity to launch first.
refresh_id=$(aws autoscaling start-instance-refresh --region "$region" \
  --auto-scaling-group-name "$group" --strategy Rolling \
  --preferences 'MinHealthyPercentage=100,MaxHealthyPercentage=200,InstanceWarmup=120,SkipMatching=false' \
  --query InstanceRefreshId --output text)
echo "Started $group instance refresh $refresh_id."

for attempt in {1..80}; do
  details=$(aws autoscaling describe-instance-refreshes --region "$region" \
    --auto-scaling-group-name "$group" --instance-refresh-ids "$refresh_id" \
    --query 'InstanceRefreshes[0].[Status,PercentageComplete,StatusReason]' --output text)
  read -r status percent reason <<< "$details"
  echo "Attempt $attempt: $group refresh $refresh_id is $status (${percent:-0}%): ${reason:-none}"
  case "$status" in
    Successful) exit 0 ;;
    Pending|InProgress|Baking|CheckpointDelay|None) ;;
    *) echo "::error::Auto Scaling refresh $refresh_id for $group ended with $status." >&2; exit 1 ;;
  esac
  sleep 15
done

echo "::error::Timed out waiting for Auto Scaling refresh $refresh_id for $group." >&2
exit 1
