import Image from "next/image";

interface BrandLogoProps {
  className?: string;
  alt?: string;
}

export function BrandLogo({
  className = "w-36",
  alt = "Chandigarh University CodeSkill",
}: BrandLogoProps) {
  return (
    <Image
      src="/codeskill-cu-logo.svg"
      alt={alt}
      width={824}
      height={344}
      unoptimized
      className={`block h-auto max-w-full shrink-0 dark:rounded-md dark:bg-white ${className}`}
    />
  );
}
