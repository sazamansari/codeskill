terraform {
  required_version = ">= 1.5.0"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region              = var.aws_region
  allowed_account_ids = [var.aws_account_id]
}

# Add only the Auto Scaling permissions required by deploy.yml. The existing
# role trust, ECR permissions, and other inline policies remain managed separately.
resource "aws_iam_role_policy" "standalone_instance_deployment" {
  name = "CodeSkillStandaloneInstanceDeployment"
  role = var.github_deploy_role_name

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid      = "DescribeProductionAutoScalingGroupsAndRefreshes"
        Effect   = "Allow"
        Action   = ["autoscaling:DescribeAutoScalingGroups", "autoscaling:DescribeInstanceRefreshes"]
        Resource = "*"
      },
      {
        Sid      = "StartProductionAutoScalingInstanceRefresh"
        Effect   = "Allow"
        Action   = ["autoscaling:StartInstanceRefresh"]
        Resource = [
          "arn:aws:autoscaling:${var.aws_region}:${var.aws_account_id}:autoScalingGroup:*:autoScalingGroupName/${var.frontend_asg_name}",
          "arn:aws:autoscaling:${var.aws_region}:${var.aws_account_id}:autoScalingGroup:*:autoScalingGroupName/${var.backend_asg_name}"
        ]
      }
    ]
  })
}
