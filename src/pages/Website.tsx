import React from 'react';
import { SubModuleGrid } from '../components/SubModuleGrid';
import { getModulesByCategory } from '../data/capabilityRegistry';

const Website = () => {
  return (
    <SubModuleGrid
      titleEn="Website & Communication"
      titleBn="ওয়েবসাইট ও যোগাযোগ"
      descriptionEn="Manage public website content, notices, and communications."
      descriptionBn="প্রতিষ্ঠানের ওয়েবসাইট কনটেন্ট, নোটিশ এবং যোগাযোগ পরিচালনা করুন।"
      modules={getModulesByCategory('website')}
    />
  );
};

export default Website;
