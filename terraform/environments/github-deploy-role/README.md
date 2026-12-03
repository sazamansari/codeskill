# GitHub Actions deployment role policy

This small Terraform stack configures the Auto Scaling permissions required by the production workflow to refresh the frontend and backend groups. It does not create or replace the role, change its OIDC trust, modify ECR permissions, or touch application, database, or networking resources.

The AWS provider is restricted to account `772759382177`. Run it with an AWS identity that can update the inline policy on `codeskill-prod-github-deploy`:

```sh
terraform init
terraform plan
terraform apply
```

Review the plan before applying. The policy grants `autoscaling:StartInstanceRefresh` only to the configured frontend and backend Auto Scaling groups. AWS requires `Resource: "*"` for `DescribeAutoScalingGroups` and `DescribeInstanceRefreshes`.
