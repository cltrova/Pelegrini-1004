import { EcommerceWorkspaceView } from '@/components/ecommerce/EcommerceWorkspaceView';
import { useEcommerceWorkspace } from '@/hooks/useEcommerceWorkspace';
export default function EcommerceListingsPage() {
 const data=useEcommerceWorkspace('listings');
 return <EcommerceWorkspaceView kind="listings" data={data}/>;
}
